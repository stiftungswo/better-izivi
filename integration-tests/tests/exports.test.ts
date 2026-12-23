import { client, authHeaders } from '../src/client';
import { expectPdf, pdfText } from '../src/pdf';
import { Session, signInAsAdmin } from '../src/auth';
import {
  createConfirmedService,
  createServiceSpecification,
  registerCivilServant,
  registerAndSignInCivilServant,
} from '../src/fixtures';

describe('PDF export endpoints', () => {
  let admin: Session;
  let civilServant: Session;
  let serviceId: number;
  // Unique per run, so finding it in a PDF proves this run's data was rendered.
  // Short, because table cells wrap long words.
  const lastName = `X${Date.now().toString(36)}`;

  beforeAll(async () => {
    admin = await signInAsAdmin();
    civilServant = await registerAndSignInCivilServant();
    const serviceSpecificationId = await createServiceSpecification(admin.token);
    const user = await registerCivilServant({ last_name: lastName });
    const service = await createConfirmedService(admin.token, user.id, serviceSpecificationId, {
      beginning: '2035-01-01',
      ending: '2035-01-26',
    });
    serviceId = service.id;
  });

  describe('GET /v1/phone_list.pdf', () => {
    it('is admin-only', async () => {
      const response = await client.get('/v1/phone_list.pdf', {
        params: { token: civilServant.token, phone_list: { beginning: '2035-01-01', ending: '2035-01-31' } },
      });

      expect(response.status).toBe(401);
    });

    it('renders a pdf for an admin token', async () => {
      const response = await client.get('/v1/phone_list.pdf', {
        params: { token: admin.token, phone_list: { beginning: '2035-01-01', ending: '2035-01-31' } },
        responseType: 'arraybuffer',
      });

      expectPdf(response);
      expect(pdfText(response.data)).toContain(lastName);
    });

    it('rejects a missing token', async () => {
      const response = await client.get('/v1/phone_list.pdf', {
        params: { phone_list: { beginning: '2035-01-01', ending: '2035-01-31' } },
      });

      expect(response.status).toBe(400);
    });
  });

  describe('GET /v1/payments_list.pdf', () => {
    it('renders a pdf of pending payments for an admin token', async () => {
      const response = await client.get('/v1/payments_list.pdf', {
        params: { token: admin.token, payment: 'pending' },
        responseType: 'arraybuffer',
      });

      expectPdf(response);
    });

    it('is admin-only', async () => {
      const response = await client.get('/v1/payments_list.pdf', {
        params: { token: civilServant.token, payment: 'pending' },
      });

      expect(response.status).toBe(401);
    });
  });

  describe('GET /v1/expenses_overview.pdf', () => {
    it('renders a pdf for an admin token', async () => {
      const response = await client.get('/v1/expenses_overview.pdf', {
        params: { token: admin.token, expenses_overview: { beginning: '2035-01-01', ending: '2035-01-31' } },
        responseType: 'arraybuffer',
      });

      expectPdf(response);
      expect(pdfText(response.data)).toContain(lastName);
    });

    it('is admin-only', async () => {
      const response = await client.get('/v1/expenses_overview.pdf', {
        params: {
          token: civilServant.token,
          expenses_overview: { beginning: '2035-01-01', ending: '2035-01-31' },
        },
      });

      expect(response.status).toBe(401);
    });
  });

  describe('GET /v1/export_certificate/:id', () => {
    it('is unauthenticated-rejected', async () => {
      const response = await client.get(`/v1/export_certificate/${serviceId}`);

      expect(response.status).toBe(401);
    });

    it('is admin-only', async () => {
      const response = await client.get(`/v1/export_certificate/${serviceId}`, {
        headers: authHeaders(civilServant.token),
      });

      expect(response.status).toBe(401);
    });

    it('renders a docx for an admin token', async () => {
      const response = await client.get(`/v1/export_certificate/${serviceId}.docx`, {
        params: { token: admin.token },
        responseType: 'arraybuffer',
      });

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('wordprocessingml.document');
      // A docx is a zip archive.
      expect(Buffer.from(response.data).subarray(0, 2).toString()).toBe('PK');
      expect(response.data.byteLength).toBeGreaterThan(1000);
    });

    it('rejects a civil servant token for the docx', async () => {
      const response = await client.get(`/v1/export_certificate/${serviceId}.docx`, {
        params: { token: civilServant.token },
      });

      expect(response.status).toBe(401);
    });

    it('renders a 404 for a non-existent service', async () => {
      const response = await client.get('/v1/export_certificate/-1', { headers: authHeaders(admin.token) });

      expect(response.status).toBe(404);
    });
  });
});
