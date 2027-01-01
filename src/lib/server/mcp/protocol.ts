/**
 * Minimal MCP server over the "Streamable HTTP" transport: one JSON-RPC message
 * per POST, JSON reply, no sessions and no server-to-client stream. That is all
 * assistants need to list and call tools, so the official SDK is not a dependency.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
 */

/** Newest first: the first one is the fallback for unknown client versions. */
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export type ToolArguments = Record<string, unknown>;

export interface Tool<Context> {
	name: string;
	description: string;
	inputSchema: {
		type: 'object';
		properties: Record<string, object>;
		required?: string[];
		additionalProperties: false;
	};
	annotations: { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint: false };
	/** The return value is sent to the model as JSON. */
	run: (context: Context, args: ToolArguments) => Promise<unknown>;
}

/** Failure the model can read and correct: its message is sent back as is. */
export class ToolError extends Error {}

interface McpServerOptions<Context> {
	name: string;
	version: string;
	instructions: string;
	tools: Tool<Context>[];
	/** Called only when a tool runs, so listing tools needs no login. */
	getContext: () => Promise<Context>;
}

type JsonRpcId = string | number | null;
type JsonRpcResponse = { jsonrpc: '2.0'; id: JsonRpcId } & (
	| { result: unknown }
	| { error: { code: number; message: string } }
);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
	return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Answers one raw JSON-RPC message.
 * @returns null for notifications, which have no reply
 */
export async function handleMessage<Context>(
	rawMessage: string,
	options: McpServerOptions<Context>
): Promise<JsonRpcResponse | null> {
	let message: unknown;
	try {
		message = JSON.parse(rawMessage);
	} catch {
		return errorResponse(null, PARSE_ERROR, 'Invalid JSON.');
	}
	if (!isObject(message) || typeof message.method !== 'string')
		return errorResponse(null, INVALID_REQUEST, 'Expected a single JSON-RPC request.');
	if (message.id === undefined) return null;

	const id = message.id as JsonRpcId;
	const params = isObject(message.params) ? message.params : {};

	switch (message.method) {
		case 'initialize':
			return {
				jsonrpc: '2.0',
				id,
				result: {
					protocolVersion:
						SUPPORTED_VERSIONS.find((v) => v === params.protocolVersion) ?? SUPPORTED_VERSIONS[0],
					capabilities: { tools: {} },
					serverInfo: { name: options.name, version: options.version },
					instructions: options.instructions
				}
			};
		case 'ping':
			return { jsonrpc: '2.0', id, result: {} };
		case 'tools/list':
			return {
				jsonrpc: '2.0',
				id,
				result: { tools: options.tools.map(({ run: _run, ...definition }) => definition) }
			};
		case 'tools/call': {
			const tool = options.tools.find((t) => t.name === params.name);
			if (!tool) return errorResponse(id, INVALID_PARAMS, `Unknown tool: ${params.name}`);
			const args = isObject(params.arguments) ? params.arguments : {};
			return { jsonrpc: '2.0', id, result: await callTool(tool, args, options.getContext) };
		}
		default:
			return errorResponse(id, METHOD_NOT_FOUND, `Unsupported method: ${message.method}`);
	}
}

// A failed tool is not a protocol error: MCP wants it as a result with isError,
// so the model reads the reason and can retry.
async function callTool<Context>(
	tool: Tool<Context>,
	args: ToolArguments,
	getContext: () => Promise<Context>
) {
	try {
		const known = Object.keys(tool.inputSchema.properties);
		const unknown = Object.keys(args).filter((key) => !known.includes(key));
		if (unknown.length > 0)
			throw new ToolError(`Unknown arguments: ${unknown.join(', ')}. Use: ${known.join(', ')}.`);
		const result = await tool.run(await getContext(), args);
		return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false };
	} catch (err) {
		if (!(err instanceof ToolError)) console.error(`mcp ${tool.name} failed:`, err);
		const text = err instanceof ToolError ? err.message : 'Internal error, see the server logs.';
		return { content: [{ type: 'text', text }], isError: true };
	}
}
