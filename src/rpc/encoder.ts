import { RPCMethod } from "./types.js";

export type EncodedRpcRequest = [[readonly [string, string, null, "generic"]]];

export function encodeRpcRequest(method: RPCMethod, params: unknown[]): EncodedRpcRequest {
  const paramsJson = JSON.stringify(params);
  return [[[method, paramsJson, null, "generic"]]];
}

export function buildRequestBody(
  rpcRequest: EncodedRpcRequest,
  csrfToken?: string,
): string {
  const requestJson = JSON.stringify(rpcRequest);
  const parts = [`f.req=${encodeURIComponent(requestJson)}`];

  if (csrfToken) {
    parts.push(`at=${encodeURIComponent(csrfToken)}`);
  }

  return `${parts.join("&")}&`;
}
