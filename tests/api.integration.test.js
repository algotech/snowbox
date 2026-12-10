/**
 * Integration tests for the api module against the real axios library.
 *
 * Unlike api.test.js, axios is NOT mocked here: every request goes over HTTP
 * to a local server started for this suite, so these tests catch behaviour
 * changes when axios is upgraded (request building, serialisation, response
 * and error shapes).
 */
import http from 'node:http';
import axios from 'axios';

import api from '../src/api';
import provider from '../src/provider';
import { snowboxMiddleware } from '../src/middleware';
import { fetch as fetchAction } from '../src/actions';
import { entity } from '../src/entity';
import { contentTypes } from '../src/constants';

let server;
let baseUrl;
let lastRequest;
let nextResponse;

const respondWith = (status, body, headers = {}) => {
  nextResponse = { status, body, headers };
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      lastRequest = {
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        rawQuery: decodeURIComponent(url.search),
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };

      const { status, body, headers } = nextResponse;
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(() => {
  lastRequest = undefined;
  respondWith(200, { ok: true });
});

describe('api with real axios', () => {
  it('is running against axios 1.x', () => {
    expect(axios.VERSION).toMatch(/^1\./);
  });

  describe('requests', () => {
    let testApi;

    beforeAll(() => {
      testApi = api({
        baseUrl,
        tokenHeader: 'X-Auth-Token',
        getAuthToken: async () => 'secret-token',
      });
    });

    it('sends GET with query params, JSON content type and auth header', async () => {
      await testApi.get('/users', { page: 2, q: 'snow box' });

      expect(lastRequest.method).toBe('GET');
      expect(lastRequest.path).toBe('/users');
      expect(lastRequest.query).toStrictEqual({ page: '2', q: 'snow box' });
      expect(lastRequest.headers['x-auth-token']).toBe('secret-token');
      expect(lastRequest.headers['content-type'])
        .toBe('application/json; charset=utf-8');
    });

    it('serialises array query params the same way as axios 0.x', async () => {
      await testApi.get('/users', { ids: [1, 2] });

      // axios keeps the "ids[]=1&ids[]=2" format across 0.x and 1.x
      expect(lastRequest.rawQuery).toBe('?ids[]=1&ids[]=2');
    });

    it.each(['post', 'put', 'patch'])(
      'sends %s with a JSON body',
      async (method) => {
        const data = { name: 'Snow', nested: { a: [1, 2] } };

        await testApi[method]('/users/1', data, { notify: 'yes' });

        expect(lastRequest.method).toBe(method.toUpperCase());
        expect(lastRequest.path).toBe('/users/1');
        expect(lastRequest.query).toStrictEqual({ notify: 'yes' });
        expect(JSON.parse(lastRequest.body)).toStrictEqual(data);
        expect(lastRequest.headers['x-auth-token']).toBe('secret-token');
      }
    );

    it('sends an empty JSON object when no body is given', async () => {
      await testApi.post('/users');

      expect(JSON.parse(lastRequest.body)).toStrictEqual({});
    });

    it('sends DELETE through remove()', async () => {
      respondWith(204);

      const response = await testApi.remove('/users/1');

      expect(lastRequest.method).toBe('DELETE');
      expect(lastRequest.path).toBe('/users/1');
      expect(response.status).toBe(204);
    });

    it('sends multipart form data with a boundary', async () => {
      await testApi.post(
        '/upload',
        { title: 'Report', count: 3 },
        undefined,
        contentTypes.FORM_DATA
      );

      const contentType = lastRequest.headers['content-type'];
      expect(contentType).toMatch(/^multipart\/form-data; ?boundary=/);

      const boundary = contentType.split('boundary=')[1];
      expect(lastRequest.body).toContain(`--${boundary}`);
      expect(lastRequest.body)
        .toMatch(/name="title"\r\n\r\nReport\r\n/);
      expect(lastRequest.body)
        .toMatch(/name="count"\r\n\r\n3\r\n/);
    });

    it('rejects form data that is not an object', async () => {
      await expect(
        testApi.post('/upload', 'text', undefined, contentTypes.FORM_DATA)
      ).rejects.toThrow('[Snowbox API] data must be object');
    });

    it('omits the auth header when no token options are given', async () => {
      await api({ baseUrl }).get('/public');

      expect(lastRequest.headers['x-auth-token']).toBeUndefined();
    });
  });

  describe('responses', () => {
    it('resolves with an axios response whose data is the parsed JSON body', async () => {
      respondWith(200, { data: { id: 1, name: 'Snow' } }, { 'X-Total': '10' });

      const response = await api({ baseUrl }).get('/users/1');

      expect(response.status).toBe(200);
      expect(response.data).toStrictEqual({ data: { id: 1, name: 'Snow' } });
      expect(response.headers['x-total']).toBe('10');
    });

    it('rejects on non-2xx responses with status and body on the error', async () => {
      respondWith(422, { errors: { name: 'required' } });

      const error = await api({ baseUrl }).post('/users', {})
        .catch(e => e);

      expect(axios.isAxiosError(error)).toBe(true);
      expect(error.response.status).toBe(422);
      expect(error.response.data).toStrictEqual({ errors: { name: 'required' } });
      // The middleware passes error.status to the failure action.
      expect(error.status).toBe(422);
    });

    it('rejects with a network error when the server is unreachable', async () => {
      const unreachable = api({ baseUrl: 'http://127.0.0.1:1' });

      const error = await unreachable.get('/users').catch(e => e);

      expect(axios.isAxiosError(error)).toBe(true);
      expect(error.response).toBeUndefined();
      expect(error.code).toBe('ECONNREFUSED');
    });
  });
});

describe('provider and middleware with real axios', () => {
  it('fetches a list end to end and exposes data through Response', async () => {
    respondWith(200, { data: [{ id: 1 }, { id: 2 }] });

    const userProvider = provider(api({ baseUrl }))({ particle: 'users' });
    const response = await userProvider.fetch({ page: 1 });

    expect(lastRequest.path).toBe('/users');
    expect(lastRequest.query).toStrictEqual({ page: '1' });
    expect(response.original.data).toStrictEqual({ data: [{ id: 1 }, { id: 2 }] });
  });

  it('dispatches a failure action carrying the HTTP status', async () => {
    respondWith(404, { message: 'not found' });

    const users = entity('users', provider(api({ baseUrl }))({ particle: 'users' }));
    const next = jest.fn(action => action);
    const store = { getState: () => ({ snowbox: {} }) };

    const result = await snowboxMiddleware(store)(next)(
      fetchAction([users])({ page: 1 })
    );

    expect(result.type).toMatch(/FAILURE$/);
    expect(result.statusCode).toBe(404);
    expect(result.error.response.data).toStrictEqual({ message: 'not found' });
  });
});
