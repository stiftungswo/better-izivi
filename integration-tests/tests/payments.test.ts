import { client, authHeaders } from '../src/client';
import { Session, signInAsAdmin } from '../src/auth';
import {
  createConfirmedService,
  createServiceSpecification,
  registerCivilServant,
  registerAndSignInCivilServant,
} from '../src/fixtures';

describe('V1::PaymentsController', () => {
  let admin: Session;
  let civilServant: Session;
  let serviceSpecificationId: number;
  let weeksFromNow = 560;

  // Payment#payment_timestamp is floored to the whole second
  // (Payment.floor_time) and there's nothing else to key a payment by, so
  // two `POST /v1/payments` calls landing in the same wall-clock second
  // would collide and get merged into one payment. This suite runs fast
  // enough for that to actually happen, so force a fresh second first.
  async function waitForNextSecond(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 50));
  }

  async function createReadyForPaymentExpenseSheet(): Promise<number> {
    const user = await registerCivilServant();
    await createConfirmedService(admin.token, user.id, serviceSpecificationId, weeksFromNow++);

    const userResponse = await client.get(`/v1/users/${user.id}`, { headers: authHeaders(admin.token) });
    const expenseSheetId = userResponse.data.expense_sheets[0].id;

    await client.put(
      `/v1/expense_sheets/${expenseSheetId}`,
      { expense_sheet: { state: 'ready_for_payment', work_days: 1 } },
      { headers: authHeaders(admin.token) }
    );

    return expenseSheetId;
  }

  beforeAll(async () => {
    admin = await signInAsAdmin();
    civilServant = await registerAndSignInCivilServant();
    serviceSpecificationId = await createServiceSpecification(admin.token);
  });

  it('rejects a civil servant from the payments index', async () => {
    const response = await client.get('/v1/payments', { headers: authHeaders(civilServant.token) });

    expect(response.status).toBe(401);
  });

  it('lets an admin list payments', async () => {
    const response = await client.get('/v1/payments', { headers: authHeaders(admin.token) });

    expect(response.status).toBe(200);
    expect(Array.isArray(response.data)).toBe(true);
  });

  it('takes a ready_for_payment expense sheet through create -> confirm', async () => {
    await waitForNextSecond();
    await createReadyForPaymentExpenseSheet();

    const createPaymentResponse = await client.post('/v1/payments', {}, { headers: authHeaders(admin.token) });
    // NB: PaymentsController#create passes `state: :created` (not `status:`) to
    // `render`, so Rails silently ignores it and responds 200 rather than 201.
    // Captured here as the current contract, not asserting it's correct.
    expect(createPaymentResponse.status).toBe(200);
    expect(createPaymentResponse.data.state).toBe('payment_in_progress');
    const paymentTimestamp = createPaymentResponse.data.payment_timestamp;

    const confirmResponse = await client.put(
      `/v1/payments/${paymentTimestamp}/confirm`,
      {},
      { headers: authHeaders(admin.token) }
    );
    expect(confirmResponse.status).toBe(200);
    expect(confirmResponse.data.state).toBe('paid');
  });

  it('shows a payment as json, and exports the pain XML via a token', async () => {
    await waitForNextSecond();
    await createReadyForPaymentExpenseSheet();
    const createPaymentResponse = await client.post('/v1/payments', {}, { headers: authHeaders(admin.token) });
    const paymentTimestamp = createPaymentResponse.data.payment_timestamp;

    const showResponse = await client.get(`/v1/payments/${paymentTimestamp}`, { headers: authHeaders(admin.token) });
    expect(showResponse.status).toBe(200);
    expect(showResponse.data).toEqual(
      expect.objectContaining({ payment_timestamp: paymentTimestamp, state: 'payment_in_progress' })
    );

    const xmlResponse = await client.get(`/v1/payments/${paymentTimestamp}.xml`, {
      params: { token: admin.token },
      responseType: 'arraybuffer',
    });
    expect(xmlResponse.status).toBe(200);
    expect(xmlResponse.headers['content-type']).toContain('xml');
  });

  it('pays out the exact expenses, in the payment and in the pain XML', async () => {
    const specId = await createServiceSpecification(admin.token, {
      accommodation_expenses: 500,
      work_days_expenses: { breakfast: 400, lunch: 900, dinner: 700 },
      first_day_expenses: { breakfast: 0, lunch: 900, dinner: 700 },
      last_day_expenses: { breakfast: 400, lunch: 900, dinner: 0 },
    });
    const headers = authHeaders(admin.token);
    const lastName = `Payout${Date.now()}`;
    const user = await registerCivilServant({ last_name: lastName });
    // Within a single month, so there is exactly one sheet holding both the first and the last day.
    await createConfirmedService(admin.token, user.id, specId, { beginning: '2035-01-01', ending: '2035-01-26' });
    const userResponse = await client.get(`/v1/users/${user.id}`, { headers });
    expect(userResponse.data.expense_sheets).toHaveLength(1);
    const sheetId = userResponse.data.expense_sheets[0].id;

    const updateResponse = await client.put(
      `/v1/expense_sheets/${sheetId}`,
      {
        expense_sheet: {
          work_days: 20,
          workfree_days: 6,
          sick_days: 0,
          paid_vacation_days: 0,
          unpaid_vacation_days: 0,
          driving_expenses: 1234,
          clothing_expenses: 5980,
          extraordinary_expenses: 1000,
          state: 'ready_for_payment',
        },
      },
      { headers }
    );
    // In Rappen. Every day adds 750 pocket money and 500 accommodation to the meals:
    // first day 2850 + last day 2550 + 18 work days and 6 workfree days at 3250
    // + 1234 driving + 5980 clothing + 1000 extraordinary.
    const expectedTotal = 2850 + 2550 + (18 + 6) * 3250 + 1234 + 5980 + 1000;
    expect(updateResponse.status).toBe(200);
    expect(updateResponse.data.total).toBe(expectedTotal);

    await waitForNextSecond();
    const paymentResponse = await client.post('/v1/payments', {}, { headers });
    const { payment_timestamp: paymentTimestamp, total, expense_sheets: sheets } = paymentResponse.data as {
      payment_timestamp: number;
      total: number;
      expense_sheets: { id: number; total: number; user: { bank_iban: string } }[];
    };
    // A payment collects every ready sheet in the database, not just this one.
    expect(sheets.find((sheet) => sheet.id === sheetId)).toMatchObject({
      total: expectedTotal,
      user: { bank_iban: 'CH9300762011623852957' },
    });
    expect(total).toBe(sheets.reduce((sum, sheet) => sum + sheet.total, 0));

    const xmlResponse = await client.get(`/v1/payments/${paymentTimestamp}.xml`, {
      params: { token: admin.token },
      responseType: 'text',
    });
    const xml = xmlResponse.data as string;
    expect(xml).toContain(`<NbOfTxs>${sheets.length}</NbOfTxs>`);
    expect(xml).toContain(`<CtrlSum>${(total / 100).toFixed(2)}</CtrlSum>`);
    const transaction = xml.split('<CdtTrfTxInf>').find((part) => part.includes(lastName));
    expect(transaction).toContain(`<InstdAmt Ccy="CHF">${(expectedTotal / 100).toFixed(2)}</InstdAmt>`);
    expect(transaction).toContain('<IBAN>CH9300762011623852957</IBAN>');
  });

  it('forbids a civil servant from creating, viewing, confirming or cancelling payments', async () => {
    const headers = authHeaders(civilServant.token);

    expect((await client.post('/v1/payments', {}, { headers })).status).toBe(401);
    expect((await client.get('/v1/payments/1', { headers })).status).toBe(401);
    expect((await client.put('/v1/payments/1/confirm', {}, { headers })).status).toBe(401);
    expect((await client.delete('/v1/payments/1', { headers })).status).toBe(401);
    expect((await client.get('/v1/payments/1.xml', { params: { token: civilServant.token } })).status).toBe(401);
  });

  it('cancels a payment back to ready_for_payment', async () => {
    await waitForNextSecond();
    await createReadyForPaymentExpenseSheet();
    const createPaymentResponse = await client.post('/v1/payments', {}, { headers: authHeaders(admin.token) });
    const paymentTimestamp = createPaymentResponse.data.payment_timestamp;

    const cancelResponse = await client.delete(`/v1/payments/${paymentTimestamp}`, {
      headers: authHeaders(admin.token),
    });
    expect(cancelResponse.status).toBe(200);
    expect(cancelResponse.data.state).toBe('ready_for_payment');

    const showAfterCancel = await client.get(`/v1/payments/${paymentTimestamp}`, {
      headers: authHeaders(admin.token),
    });
    expect(showAfterCancel.status).toBe(404);
  });
});
