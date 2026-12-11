import { describe, expect, it, vi } from 'vitest';
import {
	EGEN_MODULE_NAME,
	hostOriginsUrl,
	isOwnPath,
	startEgenIntegration,
	type EgenRouter,
} from './egenIntegration';

function makeRouter(initial = '/home/workflows') {
	const state = { fullPath: initial };
	const listeners = new Set<() => void>();
	const router: EgenRouter = {
		currentRoute: { value: state },
		push: vi.fn(async (path: string) => {
			state.fullPath = path;
			listeners.forEach((l) => l());
		}),
		afterEach: (guard) => {
			listeners.add(guard);
			return () => listeners.delete(guard);
		},
	};
	return { router, listeners };
}

function makeEgen(overrides: Record<string, unknown> = {}) {
	const stop = vi.fn();
	const bind = vi.fn(async () => stop);
	const close = vi.fn();
	const egen = { connected: true, has: () => true, close, navigation: { bind }, ...overrides };
	return { egen, bind, stop, close };
}

const flush = async () => await new Promise((r) => setTimeout(r, 0));

describe('isOwnPath', () => {
	it('accepts app paths and refuses anything that could leave the app', () => {
		expect(isOwnPath('/workflow/abc?x=1')).toBe(true);
		for (const bad of ['//evil.org', 'https://evil.org', 'workflow', '/a\\b', '/a\nb', '/a\u007fb']) {
			expect(isOwnPath(bad)).toBe(false);
		}
	});
});

describe('hostOriginsUrl', () => {
	it('follows the base path n8n is served under', () => {
		expect(hostOriginsUrl()).toBe('/egen-host-origins.json');
		expect(hostOriginsUrl('/n8n')).toBe('/n8n/egen-host-origins.json');
		expect(hostOriginsUrl('/n8n/')).toBe('/n8n/egen-host-origins.json');
	});
});

describe('startEgenIntegration', () => {
	it('does nothing outside an iframe', async () => {
		const connect = vi.fn();
		const { router } = makeRouter();
		startEgenIntegration({ router, embedded: false, connect: connect as never });
		await flush();
		expect(connect).not.toHaveBeenCalled();
	});

	it('does not connect when no host origin is published', async () => {
		const connect = vi.fn();
		const { router } = makeRouter();
		startEgenIntegration({
			router,
			embedded: true,
			connect: connect as never,
			fetchJson: async () => ({ hostOrigins: [] }),
		});
		await flush();
		expect(connect).not.toHaveBeenCalled();
	});

	it('survives an unreachable origins file and a failed handshake', async () => {
		const { router } = makeRouter();
		startEgenIntegration({
			router,
			embedded: true,
			connect: vi.fn() as never,
			fetchJson: async () => {
				throw new Error('offline');
			},
		});
		const connect = vi.fn(async () => {
			throw new Error('handshake');
		});
		startEgenIntegration({
			router,
			embedded: true,
			connect: connect as never,
			fetchJson: async () => ({ hostOrigins: ['https://core.example.org'] }),
		});
		await flush();
		expect(connect).toHaveBeenCalledOnce();
	});

	it('asks for navigation only, with the origins the edge publishes', async () => {
		const { egen } = makeEgen();
		const connect = vi.fn(async () => egen);
		const { router } = makeRouter();
		startEgenIntegration({
			router,
			embedded: true,
			connect: connect as never,
			fetchJson: async () => ({ hostOrigins: ['https://core.example.org', 42] }),
		});
		await flush();
		expect(connect).toHaveBeenCalledWith({
			moduleName: EGEN_MODULE_NAME,
			hostOrigins: ['https://core.example.org'],
			capabilities: ['navigation'],
		});
	});

	it('binds navigation both ways through the router, ignoring foreign paths', async () => {
		const { egen, bind } = makeEgen();
		const { router, listeners } = makeRouter();
		startEgenIntegration({
			router,
			embedded: true,
			connect: (async () => egen) as never,
			fetchJson: async () => ({ hostOrigins: ['https://core.example.org'] }),
		});
		await flush();
		const adapter = (bind.mock.calls[0] as unknown as [Record<string, (...a: never[]) => unknown>])[0];
		expect(adapter.current()).toBe('/home/workflows');

		adapter.go('//evil.org' as never);
		adapter.go('/home/workflows' as never);
		expect(router.push).not.toHaveBeenCalled();
		adapter.go('/workflow/new' as never);
		expect(router.push).toHaveBeenCalledWith('/workflow/new');

		const notify = vi.fn();
		const unwatch = adapter.watch(notify as never) as () => void;
		await router.push('/credentials');
		expect(notify).toHaveBeenCalled();
		unwatch();
		expect(listeners.size).toBe(0);
	});

	it('does not bind when the Core refuses navigation, and undoes everything on stop', async () => {
		const refused = makeEgen({ has: () => false });
		const { router } = makeRouter();
		const stopRefused = startEgenIntegration({
			router,
			embedded: true,
			connect: (async () => refused.egen) as never,
			fetchJson: async () => ({ hostOrigins: ['https://core.example.org'] }),
		});
		await flush();
		expect(refused.bind).not.toHaveBeenCalled();
		stopRefused();
		expect(refused.close).toHaveBeenCalled();

		const ok = makeEgen();
		const stop = startEgenIntegration({
			router,
			embedded: true,
			connect: (async () => ok.egen) as never,
			fetchJson: async () => ({ hostOrigins: ['https://core.example.org'] }),
		});
		await flush();
		stop();
		expect(ok.stop).toHaveBeenCalled();
		expect(ok.close).toHaveBeenCalled();
	});
});
