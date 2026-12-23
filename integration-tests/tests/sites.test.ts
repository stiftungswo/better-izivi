import { client, authHeaders } from '../src/client';
import { Session, signInAsAdmin } from '../src/auth';
import { registerAndSignInCivilServant, SAMPLE_TERMS_PDF, siteForm, uniqueSuffix } from '../src/fixtures';

describe('V1::SitesController', () => {
  let admin: Session;
  let civilServant: Session;

  beforeAll(async () => {
    admin = await signInAsAdmin();
    civilServant = await registerAndSignInCivilServant();
  });

  async function download(url: string): Promise<Buffer> {
    const response = await client.get(url, { responseType: 'arraybuffer' });
    expect(response.status).toBe(200);
    return Buffer.from(response.data);
  }

  it('stores, serves and replaces the uploaded terms PDF', async () => {
    const headers = authHeaders(admin.token);
    const name = `Integration Test Site ${uniqueSuffix()}`;

    const createResponse = await client.post(
      '/v1/sites',
      siteForm({ name, language: 'french', termsPdf: SAMPLE_TERMS_PDF, filename: 'first.pdf' }),
      { headers }
    );
    expect(createResponse.status).toBe(201);
    expect(createResponse.data).toEqual({
      id: expect.any(Number),
      name,
      language: 'french',
      terms_pdf_filename: 'first.pdf',
      terms_pdf_url: expect.any(String),
    });
    expect((await download(createResponse.data.terms_pdf_url)).equals(SAMPLE_TERMS_PDF)).toBe(true);

    // Bytes after %%EOF are ignored by PDF readers, so this is still a valid, but different, PDF.
    const replacement = Buffer.concat([SAMPLE_TERMS_PDF, Buffer.from('\n% replaced\n')]);
    const siteUrl = `/v1/sites/${createResponse.data.id}`;
    const updateResponse = await client.put(siteUrl, siteForm({ termsPdf: replacement, filename: 'second.pdf' }), {
      headers,
    });
    expect(updateResponse.status).toBe(200);

    const showResponse = await client.get(siteUrl, { headers });
    expect(showResponse.data).toMatchObject({ name, language: 'french', terms_pdf_filename: 'second.pdf' });
    expect((await download(showResponse.data.terms_pdf_url)).equals(replacement)).toBe(true);

    const indexResponse = await client.get('/v1/sites', { headers });
    expect(indexResponse.data.map((site: { id: number }) => site.id)).toContain(createResponse.data.id);
  });

  it('rejects a site without a terms PDF', async () => {
    const response = await client.post('/v1/sites', siteForm({ name: 'No PDF', language: 'german' }), {
      headers: authHeaders(admin.token),
    });

    expect(response.status).toBe(400);
    expect(response.data.errors).toHaveProperty('terms_pdf');
  });

  it('is admin-only', async () => {
    const headers = authHeaders(civilServant.token);

    expect((await client.get('/v1/sites', { headers })).status).toBe(401);
    expect((await client.post('/v1/sites', siteForm({ name: 'Nope' }), { headers })).status).toBe(401);
  });
});
