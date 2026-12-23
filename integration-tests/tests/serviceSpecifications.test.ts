import { client, authHeaders } from '../src/client';
import { Session, signInAsAdmin } from '../src/auth';
import { createServiceSpecification, registerAndSignInCivilServant, serviceSpecificationAttributes } from '../src/fixtures';

describe('V1::ServiceSpecificationsController', () => {
  let civilServant: Session;
  let admin: Session;
  let seedSpecId: number;

  beforeAll(async () => {
    civilServant = await registerAndSignInCivilServant();
    admin = await signInAsAdmin();
    seedSpecId = await createServiceSpecification(admin.token);
  });

  it('lists specifications for any authenticated user', async () => {
    const response = await client.get('/v1/service_specifications', {
      headers: authHeaders(civilServant.token),
    });

    expect(response.status).toBe(200);
    expect(Array.isArray(response.data)).toBe(true);
    expect(response.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: seedSpecId, pocket_money: expect.any(Number) })])
    );
  });

  it('shows a single specification', async () => {
    const response = await client.get(`/v1/service_specifications/${seedSpecId}`, {
      headers: authHeaders(civilServant.token),
    });

    expect(response.status).toBe(200);
    expect(response.data.id).toBe(seedSpecId);
  });

  it('forbids a civil servant from creating a specification', async () => {
    const response = await client.post(
      '/v1/service_specifications',
      { service_specification: await serviceSpecificationAttributes(admin.token) },
      { headers: authHeaders(civilServant.token) }
    );

    expect(response.status).toBe(401);
  });

  it('forbids a civil servant from updating a specification', async () => {
    const response = await client.put(
      `/v1/service_specifications/${seedSpecId}`,
      { service_specification: { active: false } },
      { headers: authHeaders(civilServant.token) }
    );

    expect(response.status).toBe(401);
  });

  it('lets an admin create and then update a specification, preserving every field', async () => {
    const attributes = await serviceSpecificationAttributes(admin.token, {
      accommodation_expenses: 500,
      work_days_expenses: { breakfast: 400, lunch: 900, dinner: 700 },
      paid_vacation_expenses: { breakfast: 401, lunch: 901, dinner: 701 },
      first_day_expenses: { breakfast: 0, lunch: 900, dinner: 700 },
      last_day_expenses: { breakfast: 400, lunch: 900, dinner: 0 },
    });
    const headers = authHeaders(admin.token);

    const createResponse = await client.post(
      '/v1/service_specifications',
      { service_specification: attributes },
      { headers }
    );
    expect(createResponse.status).toBe(201);
    const expected = {
      ...attributes,
      id: createResponse.data.id,
      formbricks_survey_id: null,
      pocket_money: 750,
    };
    expect(createResponse.data).toEqual(expected);

    const updateResponse = await client.put(
      `/v1/service_specifications/${createResponse.data.id}`,
      { service_specification: { active: false } },
      { headers }
    );
    expect(updateResponse.status).toBe(200);

    const showResponse = await client.get(`/v1/service_specifications/${createResponse.data.id}`, { headers });
    expect(showResponse.data).toEqual({ ...expected, active: false });
  });
});
