/**
 * Narrow HTTP client contract shared between CLI (`fetch`) and hosted MCP (`axios`) runtimes.
 *
 * Keeps `@elnora-ai/cli/registry` completely independent of transport libraries, local
 * filesystem helpers, or CLI process primitives.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface CapabilityRequestOptions {
	method?: HttpMethod;
	body?: unknown;
	queryParams?: Record<string, string | number | boolean | undefined>;
	pathParams?: Record<string, string>;
	timeoutMs?: number;
	signal?: AbortSignal;
}

export interface BoundedDownloadOptions {
	queryParams?: Record<string, string | number | boolean | undefined>;
	pathParams?: Record<string, string>;
	/** Hard byte ceiling to abort oversized streams before buffering into memory. */
	maxBytes?: number;
	/** Follow a single 3xx redirect to a validated storage host without forwarding API credentials. */
	followTrustedStorageRedirect?: boolean;
	signal?: AbortSignal;
}

export interface BoundedDownloadResult {
	bytes: Uint8Array;
	contentType: string;
	contentDisposition?: string | null;
	headers: Record<string, string>;
	exceededLimit: boolean;
	sizeBytes: number;
}

export interface CapabilityClient {
	request<T = unknown>(endpoint: string, options?: CapabilityRequestOptions): Promise<T>;
	get<T = unknown>(endpoint: string, options?: Omit<CapabilityRequestOptions, "method" | "body">): Promise<T>;
	post<T = unknown>(
		endpoint: string,
		body?: unknown,
		options?: Omit<CapabilityRequestOptions, "method" | "body">,
	): Promise<T>;
	put<T = unknown>(
		endpoint: string,
		body?: unknown,
		options?: Omit<CapabilityRequestOptions, "method" | "body">,
	): Promise<T>;
	patch<T = unknown>(
		endpoint: string,
		body?: unknown,
		options?: Omit<CapabilityRequestOptions, "method" | "body">,
	): Promise<T>;
	del<T = unknown>(endpoint: string, options?: Omit<CapabilityRequestOptions, "method" | "body">): Promise<T>;
	downloadBounded(endpoint: string, options?: BoundedDownloadOptions): Promise<BoundedDownloadResult>;
}
