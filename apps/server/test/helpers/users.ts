import type { MeResponse, ProjectDto } from '@qa/core';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { expect } from 'vitest';
import { API_PREFIX } from '../../src/common/http/api-prefix.js';

export const API = `/${API_PREFIX}`;
export const PASSWORD = 'correct horse battery staple';

export interface TestUser {
  agent: ReturnType<typeof request.agent>;
  me: MeResponse;
  orgId: string;
  email: string;
}

let counter = 0;

/** Registers a fresh user (with personal organization) and returns a cookie-carrying agent. */
export async function registerUser(http: App, name = 'Test User'): Promise<TestUser> {
  counter += 1;
  const email = `user${counter}-${Date.now()}@example.com`;
  const agent = request.agent(http);
  const response = await agent
    .post(`${API}/auth/register`)
    .send({ name, email, password: PASSWORD })
    .expect(201);
  const me = response.body as MeResponse;
  const orgId = me.organizations[0]?.id;
  expect(orgId).toBeDefined();
  return { agent, me, orgId: orgId as string, email };
}

export async function createProject(
  user: TestUser,
  websiteUrl = 'https://shop.example.com',
  orgId = user.orgId,
): Promise<ProjectDto> {
  const response = await user.agent
    .post(`${API}/projects`)
    .set('x-organization-id', orgId)
    .send({ name: 'Store', websiteUrl })
    .expect(201);
  return response.body as ProjectDto;
}
