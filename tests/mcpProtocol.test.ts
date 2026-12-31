import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleMessage, ToolError, type Tool } from '../src/lib/server/mcp/protocol';

const echo: Tool<string> = {
	name: 'echo',
	description: '',
	inputSchema: { type: 'object', properties: { text: {} }, additionalProperties: false },
	annotations: { readOnlyHint: true, openWorldHint: false },
	run: async (context, args) => {
		if (args.text === 'wrong') throw new ToolError('readable reason');
		if (args.text === 'crash') throw new Error('secret detail');
		return { context, text: args.text };
	}
};

function send(message: unknown) {
	return handleMessage(typeof message === 'string' ? message : JSON.stringify(message), {
		name: 'test',
		version: '1',
		instructions: '',
		tools: [echo],
		getContext: async () => 'user'
	});
}

const call = (args: object, name = 'echo') =>
	send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

afterEach(() => vi.restoreAllMocks());

describe('handleMessage', () => {
	it('answers nothing to notifications', async () => {
		expect(await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
	});

	it('falls back to the newest version it knows', async () => {
		const reply = await send({
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '1999-01-01' }
		});
		expect(reply).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
	});

	it('lists tools without their code', async () => {
		const reply = await send({ id: 1, method: 'tools/list' });
		expect(reply).toMatchObject({ result: { tools: [{ name: 'echo' }] } });
		expect(JSON.stringify(reply)).not.toContain('run');
	});

	it.each([
		['{', -32700],
		['[]', -32600],
		[JSON.stringify({ id: 1, method: 'nope' }), -32601]
	])('rejects %s with code %d', async (message, code) => {
		expect(await send(message)).toMatchObject({ error: { code } });
	});

	it('runs a tool with the context', async () => {
		expect(await call({ text: 'hi' })).toMatchObject({
			result: { isError: false, content: [{ text: '{"context":"user","text":"hi"}' }] }
		});
	});

	it('explains expected errors and unknown arguments', async () => {
		expect(await call({ text: 'wrong' })).toMatchObject({
			result: { isError: true, content: [{ text: 'readable reason' }] }
		});
		expect(JSON.stringify(await call({ txt: 1 }))).toContain('Unknown arguments: txt');
	});

	it('keeps the details of unexpected errors in the logs', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(JSON.stringify(await call({ text: 'crash' }))).not.toContain('secret detail');
	});
});
