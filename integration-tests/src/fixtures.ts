import fs from 'fs';
import path from 'path';
import { client, authHeaders } from './client';
import { Session, signIn } from './auth';
import { normalServiceRange } from './dates';

// Must match REGIONAL_CENTER_SHORT_NAME in globalSetup.js.
export const BOOTSTRAP_REGIONAL_CENTER_SHORT_NAME = 'IT-Bootstrap';

let cachedRegionalCenterId: number | undefined;

/**
 * Returns the id of the regional center globalSetup.js inserted via SQL.
 * Falls back to whatever the index returns first if it's somehow missing,
 * so this still works if the suite is ever pointed at a database that also
 * has `rails db:seed`'s regional centers loaded.
 */
export async function firstRegionalCenterId(): Promise<number> {
  if (cachedRegionalCenterId !== undefined) {
    return cachedRegionalCenterId;
  }

  const response = await client.get('/v1/regional_centers');
  if (response.status !== 200 || !Array.isArray(response.data) || response.data.length === 0) {
    throw new Error(
      `Expected at least one regional center (globalSetup.js should have created one), got ${response.status} ${JSON.stringify(response.data)}`
    );
  }

  const bootstrapped = response.data.find(
    (center: { short_name: string }) => center.short_name === BOOTSTRAP_REGIONAL_CENTER_SHORT_NAME
  );
  cachedRegionalCenterId = (bootstrapped ?? response.data[0]).id;
  return cachedRegionalCenterId as number;
}

export interface RegisteredUser {
  email: string;
  password: string;
  id: number;
}

export function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

/**
 * Registers a brand new civil servant through the public self-registration
 * endpoint, so tests that mutate a user's services/expense sheets don't
 * disturb the shared seeded fixtures other tests rely on.
 */
export async function registerCivilServant(
  overrides: Record<string, unknown> = {}
): Promise<RegisteredUser> {
  const suffix = uniqueSuffix();
  const email = `integration-test-${suffix}@example.com`;
  const password = 'password123';
  const regionalCenterId = await firstRegionalCenterId();

  const response = await client.post('/v1/users', {
    user: {
      email,
      password,
      password_confirmation: password,
      community_password: process.env.COMMUNITY_PASSWORD ?? '123456',
      first_name: 'Integration',
      last_name: 'Test',
      address: 'Teststrasse 1',
      bank_iban: 'CH9300762011623852957',
      birthday: '2005-01-01',
      city: 'Testcity',
      health_insurance: 'Testversicherung',
      zip: '8000',
      hometown: 'Testhometown',
      phone: '079 000 00 00',
      zdp: 100_000 + (Math.floor(Date.now() + Math.random() * 1_000_000) % 800_000),
      regional_center_id: regionalCenterId,
      ...overrides,
    },
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Failed to register test user: ${response.status} ${JSON.stringify(response.data)}`
    );
  }

  return { email, password, id: response.data.id };
}

/** Registers a fresh civil servant and signs them in, in one call. */
export async function registerAndSignInCivilServant(
  overrides: Record<string, unknown> = {}
): Promise<Session> {
  const user = await registerCivilServant(overrides);
  return signIn({ email: user.email, password: user.password });
}

export const SAMPLE_TERMS_PDF = fs.readFileSync(
  path.resolve(__dirname, '..', '..', 'api', 'spec', 'fixtures', 'files', 'sample_terms.pdf')
);

/** Multipart body for the sites endpoints, the same encoding the frontend uses for the PDF upload. */
export function siteForm(fields: { name?: string; language?: string; termsPdf?: Buffer; filename?: string }): FormData {
  const form = new FormData();
  if (fields.name) form.append('site[name]', fields.name);
  if (fields.language) form.append('site[language]', fields.language);
  if (fields.termsPdf) {
    form.append('site[terms_pdf]', new Blob([fields.termsPdf], { type: 'application/pdf' }), fields.filename ?? 'terms.pdf');
  }
  return form;
}

let cachedSiteId: number | undefined;

/** A Site (required by every ServiceSpecification), created once per test file. */
export async function createSite(adminToken: string): Promise<number> {
  if (cachedSiteId !== undefined) {
    return cachedSiteId;
  }

  const response = await client.post(
    '/v1/sites',
    siteForm({ name: `Integration Test Site ${uniqueSuffix()}`, language: 'german', termsPdf: SAMPLE_TERMS_PDF }),
    { headers: authHeaders(adminToken) }
  );

  if (response.status !== 201) {
    throw new Error(`Failed to create test site: ${response.status} ${JSON.stringify(response.data)}`);
  }

  cachedSiteId = response.data.id;
  return cachedSiteId as number;
}

const noExpenses = { breakfast: 0, lunch: 0, dinner: 0 };

/** Valid ServiceSpecification attributes; identification_number is limited to 5-7 characters. */
export async function serviceSpecificationAttributes(
  adminToken: string,
  overrides: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return {
    name: `Integration Test Spec ${uniqueSuffix()}`,
    short_name: 'IT',
    identification_number: `${Math.floor(1_000_000 + Math.random() * 9_000_000)}`,
    // NB: keep this non-zero — ExpenseSheetCalculators::SuggestionsCalculator
    // divides by it unconditionally in #calculate_to_pay_days and 500s on 0.
    work_clothing_expenses: 230,
    accommodation_expenses: 0,
    site_id: await createSite(adminToken),
    active: true,
    work_days_expenses: noExpenses,
    paid_vacation_expenses: noExpenses,
    first_day_expenses: noExpenses,
    last_day_expenses: noExpenses,
    ...overrides,
  };
}

/**
 * Creates a fresh ServiceSpecification via the admin API. Tests that need a
 * service_specification_id to create a Service should call this rather than
 * assuming a seeded id (e.g. `1`) exists.
 */
export async function createServiceSpecification(
  adminToken: string,
  overrides: Record<string, unknown> = {}
): Promise<number> {
  const response = await client.post(
    '/v1/service_specifications',
    { service_specification: await serviceSpecificationAttributes(adminToken, overrides) },
    { headers: authHeaders(adminToken) }
  );

  if (response.status !== 201) {
    throw new Error(
      `Failed to create test service specification: ${response.status} ${JSON.stringify(response.data)}`
    );
  }

  return response.data.id;
}

export interface CreatedService {
  id: number;
  beginning: string;
  ending: string;
}

/**
 * Creates (as admin) a valid "normal" service for `userId`, computing
 * service_days the same way the frontend does: call calculate_service_days
 * first, then pass the result into the create call. `range` is either a
 * weeksFromNow offset or explicit dates, for tests asserting exact values.
 */
export async function createService(
  adminToken: string,
  userId: number,
  serviceSpecificationId: number,
  range: number | { beginning: string; ending: string }
): Promise<CreatedService> {
  const { beginning, ending } = typeof range === 'number' ? normalServiceRange(range) : range;

  const calculated = await client.get('/v1/services/calculate_service_days', {
    params: { beginning, ending },
    headers: authHeaders(adminToken),
  });

  if (calculated.status !== 200 || typeof calculated.data?.result !== 'number') {
    throw new Error(
      `Failed to calculate service days: ${calculated.status} ${JSON.stringify(calculated.data)}`
    );
  }

  const response = await client.post(
    '/v1/services',
    {
      service: {
        user_id: userId,
        service_specification_id: serviceSpecificationId,
        beginning,
        ending,
        service_type: 'normal',
        service_days: calculated.data.result,
        first_swo_service: true,
        long_service: false,
        probation_service: false,
      },
    },
    { headers: authHeaders(adminToken) }
  );

  if (response.status !== 201) {
    throw new Error(`Failed to create test service: ${response.status} ${JSON.stringify(response.data)}`);
  }

  return response.data;
}

/** Creates a service via createService() and immediately confirms it (generating expense sheets). */
export async function createConfirmedService(
  adminToken: string,
  userId: number,
  serviceSpecificationId: number,
  range: number | { beginning: string; ending: string }
): Promise<CreatedService> {
  const service = await createService(adminToken, userId, serviceSpecificationId, range);
  const response = await client.put(`/v1/services/${service.id}/confirm`, {}, { headers: authHeaders(adminToken) });
  if (response.status !== 200) {
    throw new Error(`Failed to confirm test service: ${response.status} ${JSON.stringify(response.data)}`);
  }
  return service;
}
