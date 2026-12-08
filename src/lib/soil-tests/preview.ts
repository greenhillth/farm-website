import CONFIG from '$lib/config';

export type PreviewIssue = { row: number | null; column: string | null; message: string };

export type PreviewRow = {
	row: number;
	fieldID: string | null;
	paddockName: string | null;
	id_sample: string | null;
	name_sample: string | null;
	sample_date: string | null;
	metrics: Record<string, number>;
	extra: Record<string, number>;
	error: string | null;
};

export type ImportPreview = {
	format: 'canonical' | 'expresssoil' | (string & {});
	formatLabel: string;
	totalRows: number;
	importableRows: number;
	columns: { source: string; target: string }[];
	extraColumns: string[];
	ignoredColumns: string[];
	rows: PreviewRow[];
	errors: PreviewIssue[];
	warnings: PreviewIssue[];
};

export type PreviewResult = { ok: true; preview: ImportPreview } | { ok: false; message: string };

const FALLBACK = 'Couldn’t check this file. Try again.';

/** Whether the server's preview allows the import to go ahead. */
export const canImport = (preview: ImportPreview) =>
	preview.errors.length === 0 && preview.importableRows > 0;

const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);

/** Sends the file to the backend, which recognises its format and checks it without saving anything. */
export async function previewImport(
	file: File,
	signal?: AbortSignal,
	fetchFn: typeof fetch = (...args) => fetch(...args)
): Promise<PreviewResult> {
	const body = new FormData();
	body.append('file', file);
	let response: Response;
	try {
		response = await fetchFn(CONFIG.backend.upload.test.preview, { method: 'POST', body, signal });
	} catch {
		if (signal?.aborted) return { ok: false, message: '' };
		return { ok: false, message: 'Couldn’t reach the server to check this file. Try again.' };
	}

	let json: unknown = null;
	try {
		json = await response.json();
	} catch {
		// Not JSON; fall through to the generic message below.
	}
	const data = json && typeof json === 'object' ? (json as Record<string, unknown>) : null;

	if (!response.ok) {
		const detail = data?.detail ?? data?.message;
		if (typeof detail === 'string' && detail.trim()) return { ok: false, message: detail };
		if (response.status === 413) {
			return { ok: false, message: 'This file is too large (the limit is 10 MB).' };
		}
		if ([502, 503, 504].includes(response.status)) {
			return { ok: false, message: 'The server is unavailable. Try again shortly.' };
		}
		return { ok: false, message: FALLBACK };
	}
	if (!data || typeof data.formatLabel !== 'string') return { ok: false, message: FALLBACK };

	const preview = data as unknown as ImportPreview;
	return {
		ok: true,
		preview: {
			...preview,
			totalRows: Number(preview.totalRows) || 0,
			importableRows: Number(preview.importableRows) || 0,
			columns: list(preview.columns),
			extraColumns: list(preview.extraColumns),
			ignoredColumns: list(preview.ignoredColumns),
			rows: list(preview.rows).map((row) => ({
				...row,
				metrics: row.metrics ?? {},
				extra: row.extra ?? {},
				error: row.error ?? null
			})),
			errors: list(preview.errors),
			warnings: list(preview.warnings)
		}
	};
}
