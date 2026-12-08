import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { ImportJob } from '../import-job.svelte';
import CsvImportWizard from './CsvImportWizard.svelte';

vi.mock('$app/paths', () => ({ resolve: (path: string) => path, asset: (path: string) => path }));

const header = 'id_sample,fieldID,sample_date,name_sample,P,ph_water';
const csv = (...rows: string[]) =>
	new File([[header, ...rows].join('\n')], 'tests.csv', { type: 'text/csv' });

function setup(fetch = vi.fn()) {
	const job = new ImportJob({ fetch, minDelayMs: 0, defaultDelayMs: 0 });
	const ondone = vi.fn();
	render(CsvImportWizard, {
		job,
		knownPaddockIds: new Set([42]),
		existingSamples: new Set(['42:1001']),
		ondone
	});
	return { ondone };
}

describe('CsvImportWizard.svelte', () => {
	it('lists a blocking problem by row and disables Continue', async () => {
		setup();

		await page
			.getByLabelText('Choose file')
			.upload(csv('1002,42,2024-05-01,A,50,6.1', '1003,abc,2024-05-01,B,50,6.1'));

		await expect
			.element(page.getByText('Row 3: fieldID “abc” isn’t a whole number.'))
			.toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
		await expect
			.element(page.getByRole('listitem').filter({ hasText: 'Check' }))
			.toHaveAttribute('aria-current', 'step');
	});

	it('asks about duplicates and sends onDuplicate=replace when chosen', async () => {
		const fetch = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).startsWith('/api/soil-tests/import?')) {
				return Response.json({ jobId: 'j1', stage: 'queued' }, { status: 202 });
			}
			return Response.json({ jobId: 'j1', stage: 'complete', inserted: 2, skipped: 0 });
		});
		const { ondone } = setup(fetch);

		await page
			.getByLabelText('Choose file')
			.upload(csv('1001,42,2024-05-01,A,50,6.1', '1002,42,2024-05-01,B,50,6.1'));
		await expect.element(page.getByText('No problems found.')).toBeVisible();
		await page.getByRole('button', { name: 'Continue' }).click();

		await expect.element(page.getByText('1 sample is already in the system')).toBeVisible();
		await page.getByRole('radio', { name: /Replace them/ }).click();
		await page.getByRole('button', { name: 'Import tests' }).click();

		await expect.element(page.getByText('Imported 2 tests')).toBeVisible();
		expect(String(fetch.mock.calls[0][0])).toBe('/api/soil-tests/import?onDuplicate=replace');

		await page.getByRole('button', { name: 'Close' }).click();
		expect(ondone).toHaveBeenCalledWith({ inserted: 2, skipped: 0 });
	});

	it('goes straight to importing when there are no duplicates, and offers Back to check on failure', async () => {
		const fetch = vi.fn(async () =>
			Response.json({ detail: 'Row 2: unknown fieldID' }, { status: 400 })
		);
		setup(fetch);

		await page.getByLabelText('Choose file').upload(csv('1002,42,2024-05-01,A,50,6.1'));
		await page.getByRole('button', { name: 'Continue' }).click();

		await expect.element(page.getByText('Row 2: unknown fieldID')).toBeVisible();
		await page.getByRole('button', { name: 'Back to check' }).click();
		await expect.element(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
	});

	describe('Excel and non-template files', () => {
		afterEach(() => vi.unstubAllGlobals());

		const workbook = () =>
			new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'lab.xlsm', {
				type: 'application/vnd.ms-excel.sheet.macroEnabled.12'
			});
		const previewBody = (over: Record<string, unknown> = {}) => ({
			format: 'expresssoil',
			formatLabel: 'expressSoil lab workbook (Raw Data sheet)',
			totalRows: 1,
			importableRows: 1,
			columns: [],
			extraColumns: ['CNR'],
			ignoredColumns: ['Sampler'],
			rows: [
				{
					row: 2,
					fieldID: '42',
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
			warnings: [{ row: 2, column: 'Se(mg/kg)', message: "'BDL' treated as empty" }],
			...over
		});

		it('sends a workbook to the preview endpoint and imports the same file', async () => {
			const previewFetch = vi.fn<typeof fetch>(async () => Response.json(previewBody()));
			vi.stubGlobal('fetch', previewFetch);
			const importFetch = vi.fn(async (input: RequestInfo | URL) =>
				String(input).startsWith('/api/soil-tests/import?')
					? Response.json({ jobId: 'j1', stage: 'queued' }, { status: 202 })
					: Response.json({ jobId: 'j1', stage: 'complete', inserted: 1, skipped: 0 })
			);
			setup(importFetch);

			await page.getByLabelText('Choose file').upload(workbook());

			await expect
				.element(page.getByText('expressSoil lab workbook (Raw Data sheet)'))
				.toBeVisible();
			await expect.element(page.getByText('Pivot West')).toBeVisible();
			await expect.element(page.getByText('4.9')).toBeVisible();
			await expect.element(page.getByText("Row 2: 'BDL' treated as empty")).toBeVisible();
			expect(String(previewFetch.mock.calls[0][0])).toBe('/api/soil-tests/import/preview');
			expect(page.getByText("Couldn't read this file as text").elements()).toHaveLength(0);

			await page.getByRole('button', { name: 'Import tests' }).click();
			await expect.element(page.getByText('Imported 1 test')).toBeVisible();
			const body = (importFetch.mock.calls[0] as unknown as [string, RequestInit])[1]
				.body as FormData;
			expect((body.get('file') as File).name).toBe('lab.xlsm');
		});

		it('asks about duplicates from the preview rows and sends onDuplicate=replace', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn<typeof fetch>(async () =>
					Response.json(
						previewBody({
							rows: [
								{
									row: 2,
									fieldID: '42',
									paddockName: 'Pivot West',
									id_sample: '1001',
									name_sample: 'A',
									sample_date: '2026-03-12',
									metrics: { P: 1 },
									extra: {},
									error: null
								}
							]
						})
					)
				)
			);
			const importFetch = vi.fn(async (input: RequestInfo | URL) =>
				String(input).startsWith('/api/soil-tests/import?')
					? Response.json({ jobId: 'j1', stage: 'queued' }, { status: 202 })
					: Response.json({ jobId: 'j1', stage: 'complete', inserted: 1, skipped: 0 })
			);
			setup(importFetch);

			await page.getByLabelText('Choose file').upload(workbook());
			await page.getByRole('button', { name: 'Import tests' }).click();

			await expect.element(page.getByText('1 sample is already in the system')).toBeVisible();
			await page.getByRole('radio', { name: /Replace them/ }).click();
			await page.getByRole('button', { name: 'Import tests' }).click();
			await expect.element(page.getByText('Imported 1 test')).toBeVisible();
			expect(String(importFetch.mock.calls[0][0])).toBe(
				'/api/soil-tests/import?onDuplicate=replace'
			);
		});

		it('blocks Import while the server reports errors', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () =>
					Response.json(
						previewBody({
							importableRows: 0,
							errors: [{ row: 3, column: 'Paddock', message: "Unknown paddock '999 - X'" }]
						})
					)
				)
			);
			setup();

			await page.getByLabelText('Choose file').upload(workbook());

			await expect.element(page.getByText("Row 3: Unknown paddock '999 - X'")).toBeVisible();
			await expect.element(page.getByRole('button', { name: 'Import tests' })).toBeDisabled();
		});

		it('shows the backend detail when the file is refused', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () =>
					Response.json({ detail: 'Couldn’t recognise this file.' }, { status: 400 })
				)
			);
			setup();

			await page.getByLabelText('Choose file').upload(workbook());

			await expect.element(page.getByText('Couldn’t recognise this file.')).toBeVisible();
			await expect
				.element(page.getByRole('button', { name: 'Import tests' }))
				.not.toBeInTheDocument();
		});

		it('sends a CSV without the template columns to the server', async () => {
			const previewFetch = vi.fn<typeof fetch>(async () => Response.json(previewBody()));
			vi.stubGlobal('fetch', previewFetch);
			setup();

			await page
				.getByLabelText('Choose file')
				.upload(new File(['Sample ID,Paddock\n1,42 - X'], 'raw.csv', { type: 'text/csv' }));

			await expect.element(page.getByText('Pivot West')).toBeVisible();
			expect(previewFetch).toHaveBeenCalledOnce();
		});
	});
});
