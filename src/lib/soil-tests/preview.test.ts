import { describe, expect, it, vi } from 'vitest';

import CONFIG from '$lib/config';
import { canImport, previewImport, type ImportPreview } from './preview';

const file = new File(['x'], 'lab.xlsm');
const body: ImportPreview = {
	format: 'expresssoil',
	formatLabel: 'expressSoil lab workbook (Raw Data sheet)',
	totalRows: 2,
	importableRows: 2,
	columns: [{ source: 'MehlichP(mg/kg)', target: 'P' }],
	extraColumns: ['CNR'],
	ignoredColumns: ['Sampler'],
	rows: [
		{
			row: 2,
			fieldID: '414503',
			paddockName: 'Pivot West',
			id_sample: '260312152',
			name_sample: 'ES22',
			sample_date: '2026-03-12',
			metrics: { P: 111.5, OM: 4.9 },
			extra: {},
			error: null
		}
	],
	errors: [],
	warnings: []
};

describe('previewImport', () => {
	it('posts the file as multipart "file" to the preview endpoint', async () => {
		const fetchMock = vi.fn(async () => Response.json(body));

		const result = await previewImport(file, undefined, fetchMock as unknown as typeof fetch);

		expect(result).toEqual({ ok: true, preview: body });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(CONFIG.backend.upload.test.preview);
		expect(init.method).toBe('POST');
		expect((init.body as FormData).get('file')).toBeInstanceOf(File);
	});

	it('fills in missing lists', async () => {
		const fetchMock = vi.fn(async () => Response.json({ formatLabel: 'x', totalRows: 0 }));
		const result = await previewImport(file, undefined, fetchMock as unknown as typeof fetch);
		expect(result.ok && result.preview.errors).toEqual([]);
	});

	it('returns the backend detail on a 400', async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({ detail: 'Couldn’t recognise this file.' }, { status: 400 })
		);
		expect(await previewImport(file, undefined, fetchMock as unknown as typeof fetch)).toEqual({
			ok: false,
			message: 'Couldn’t recognise this file.'
		});
	});

	it('falls back to a generic message when the error has no detail', async () => {
		const fetchMock = vi.fn(async () => new Response('boom', { status: 500 }));
		const result = await previewImport(file, undefined, fetchMock as unknown as typeof fetch);
		expect(result.ok).toBe(false);
	});

	it.each([
		[413, 'This file is too large (the limit is 10 MB).'],
		[502, 'The server is unavailable. Try again shortly.'],
		[503, 'The server is unavailable. Try again shortly.'],
		[504, 'The server is unavailable. Try again shortly.']
	])('maps a bare %i to a friendly message', async (status, message) => {
		const fetchMock = vi.fn(async () => new Response('<html>nginx</html>', { status }));
		expect(await previewImport(file, undefined, fetchMock as unknown as typeof fetch)).toEqual({
			ok: false,
			message
		});
	});

	it('defaults missing row fields', async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({ formatLabel: 'x', rows: [{ row: 2, fieldID: '1' }] })
		);
		const result = await previewImport(file, undefined, fetchMock as unknown as typeof fetch);
		expect(result.ok && result.preview.rows[0]).toMatchObject({
			metrics: {},
			extra: {},
			error: null
		});
	});

	it('reports a network failure', async () => {
		const fetchMock = vi.fn(async () => {
			throw new TypeError('Failed to fetch');
		});
		const result = await previewImport(file, undefined, fetchMock as unknown as typeof fetch);
		expect(result).toEqual({
			ok: false,
			message: 'Couldn’t reach the server to check this file. Try again.'
		});
	});
});

describe('canImport', () => {
	it('needs no errors and at least one importable row', () => {
		expect(canImport(body)).toBe(true);
		expect(canImport({ ...body, importableRows: 0 })).toBe(false);
		expect(
			canImport({ ...body, errors: [{ row: 3, column: null, message: 'Unknown paddock' }] })
		).toBe(false);
	});
});
