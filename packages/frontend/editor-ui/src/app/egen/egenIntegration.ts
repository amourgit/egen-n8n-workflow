import { connectToEgen } from '@egen-civitas/esm-embed-client';

/** Stable identity of the app for the EGEN Core: operator approvals and the SDK client name are keyed on it. */
export const EGEN_MODULE_NAME = '@civitas/esm-automation-app';

/**
 * What the app asks of the Core. Navigation only: n8n keeps the user's language, theme and notifications in its
 * own settings and answers for them itself. The operator approves a ceiling; a refusal is handled without error.
 */
const CAPABILITIES = ['navigation'] as const;

/** Where the edge publishes the Shell origins allowed to embed the app (EGEN_FRAME_ANCESTORS). */
const HOST_ORIGINS_URL = 'egen-host-origins.json';

/** The part of vue-router the integration uses. Paths are relative to the router base (N8N_PATH). */
export type EgenRouter = {
	currentRoute: { value: { fullPath: string } };
	push: (path: string) => Promise<unknown>;
	afterEach: (guard: () => void) => () => void;
};

export type EgenIntegrationOptions = {
	router: EgenRouter;
	/** Base path n8n is served under (window.BASE_PATH); the edge publishes its files next to the app. */
	basePath?: string;
	connect?: typeof connectToEgen;
	embedded?: boolean;
	fetchJson?: (url: string) => Promise<unknown>;
};

async function defaultFetchJson(url: string): Promise<unknown> {
	const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
	return await response.json();
}

export function hostOriginsUrl(basePath = '/'): string {
	const base = basePath.endsWith('/') ? basePath : `${basePath}/`;
	return `${base.startsWith('/') ? base : `/${base}`}${HOST_ORIGINS_URL}`;
}

async function loadHostOrigins(url: string, fetchJson: (url: string) => Promise<unknown>) {
	try {
		const body = (await fetchJson(url)) as { hostOrigins?: unknown } | null;
		return Array.isArray(body?.hostOrigins)
			? body.hostOrigins.filter((origin): origin is string => typeof origin === 'string')
			: [];
	} catch {
		return [];
	}
}

/**
 * A path the Core asks the app to open is followed only if it stays inside the app: absolute path, no
 * protocol-relative form, no backslash tricks, no control characters.
 */
export function isOwnPath(path: string): boolean {
	return (
		path.startsWith('/') &&
		!path.startsWith('//') &&
		!path.includes('\\') &&
		// eslint-disable-next-line no-control-regex
		!/[\u0000-\u001f\u007f]/.test(path)
	);
}

function isEmbedded(): boolean {
	try {
		return window.self !== window.top;
	} catch {
		// A cross-origin parent makes `window.top` unreadable in some browsers: we are framed.
		return true;
	}
}

/**
 * Connects n8n to the EGEN Core through the embed SDK (protocol v2). It does nothing outside an iframe, so a
 * standalone n8n is unchanged. Returns a function that undoes everything.
 *
 * Navigation: the Core's address bar and n8n's show the same page, in both directions, through n8n's own router
 * (no page reload). Identity, rights and API calls deliberately do not go through the Core: the user signs in to
 * n8n itself.
 */
export function startEgenIntegration({
	router,
	basePath = '/',
	connect = connectToEgen,
	embedded = isEmbedded(),
	fetchJson = defaultFetchJson,
}: EgenIntegrationOptions): () => void {
	if (!embedded) {
		return () => {};
	}

	let cancelled = false;
	let stopNavigation: (() => void) | undefined;
	let close: (() => void) | undefined;

	void (async () => {
		const hostOrigins = await loadHostOrigins(hostOriginsUrl(basePath), fetchJson);

		// Embedded without a published origin: there is no Core to talk to.
		if (cancelled || hostOrigins.length === 0) {
			return;
		}

		const egen = await connect({
			moduleName: EGEN_MODULE_NAME,
			hostOrigins,
			capabilities: [...CAPABILITIES],
		});
		if (cancelled) {
			egen.close();
			return;
		}
		close = () => egen.close();
		if (!egen.connected || !egen.has('navigation')) {
			return;
		}

		const stop = await egen.navigation.bind({
			current: () => router.currentRoute.value.fullPath,
			go: (path: string) => {
				if (isOwnPath(path) && path !== router.currentRoute.value.fullPath) {
					void router.push(path);
				}
			},
			watch: (notify: () => void) => router.afterEach(() => notify()),
			title: () => document.title,
		});
		if (cancelled) {
			stop();
		} else {
			stopNavigation = stop;
		}
	})().catch(() => {
		// The Core is optional: a failed handshake leaves n8n working on its own.
	});

	return () => {
		cancelled = true;
		stopNavigation?.();
		close?.();
	};
}
