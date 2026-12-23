import { client, authHeaders } from '../src/client';
import { ADMIN_CREDENTIALS, Session, signInAsAdmin } from '../src/auth';
import {
  createService,
  createServiceSpecification,
  registerAndSignInCivilServant,
  serviceSpecificationAttributes,
} from '../src/fixtures';

// Things the browser frontend depends on that other API clients would not notice breaking.
describe('frontend contract', () => {
  const origin = 'http://izivi.example.com';

  it('answers CORS preflight requests', async () => {
    const response = await client.options('/v1/holidays', {
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-allow-methods']).toContain('PUT');
    expect(response.headers['access-control-allow-headers']).toContain('authorization');
  });

  it('lets browsers read the Authorization header of a cross-origin sign in', async () => {
    const response = await client.post(
      '/v1/users/sign_in',
      { user: ADMIN_CREDENTIALS },
      { headers: { Origin: origin } }
    );

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-expose-headers']).toContain('Authorization');
  });

  // The frontend stores send bare attributes ({ name: ... }) and rely on
  // wrap_parameters to nest them under the resource name.
  describe('JSON bodies without a root key', () => {
    let admin: Session;
    let headers: { Authorization: string };

    beforeAll(async () => {
      admin = await signInAsAdmin();
      headers = authHeaders(admin.token);
    });

    it('creates and updates a holiday', async () => {
      const attributes = { beginning: '2031-03-03', ending: '2031-03-04', holiday_type: 'public_holiday' };
      const created = await client.post('/v1/holidays', { ...attributes, description: 'unwrapped' }, { headers });
      expect(created.status).toBe(201);

      const updated = await client.put(`/v1/holidays/${created.data.id}`, { description: 'still unwrapped' }, { headers });
      expect(updated.status).toBe(200);
      expect(updated.data).toMatchObject({ ...attributes, description: 'still unwrapped' });

      expect((await client.delete(`/v1/holidays/${created.data.id}`, { headers })).status).toBe(204);
    });

    it('creates a service specification including its nested expenses', async () => {
      const attributes = await serviceSpecificationAttributes(admin.token, {
        work_days_expenses: { breakfast: 400, lunch: 900, dinner: 700 },
      });
      const created = await client.post('/v1/service_specifications', attributes, { headers });

      expect(created.status).toBe(201);
      expect(created.data).toMatchObject(attributes);
    });

    it('updates a service', async () => {
      const civilServant = await registerAndSignInCivilServant();
      const specId = await createServiceSpecification(admin.token);
      const service = await createService(admin.token, civilServant.userId, specId, 545);

      const updated = await client.put(`/v1/services/${service.id}`, { first_swo_service: false }, { headers });
      expect(updated.status).toBe(200);
      expect(updated.data.first_swo_service).toBe(false);
    });

    it('updates a user', async () => {
      const civilServant = await registerAndSignInCivilServant();

      const updated = await client.put(`/v1/users/${civilServant.userId}`, { city: 'Biel' }, { headers });
      expect(updated.status).toBe(200);
      expect(updated.data.city).toBe('Biel');
    });
  });
});

describe('GET /version', () => {
  it('reports the running build without authentication', async () => {
    const response = await client.get('/version');

    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      sha: expect.any(String),
      branch: expect.any(String),
      built_at: expect.any(String),
    });
  });
});
