import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./rpc-contract";

export function usePluginStateQuery(enabled = true) {
  return experimental_useRpcQuery({
    contract: rpcContract,
    method: "state_get",
    input: null,
    enabled,
  });
}

export function useThreadScopeQuery(
  threadId: string | null,
  projectId?: string | null,
  enabled = true,
) {
  return experimental_useRpcQuery({
    contract: rpcContract,
    method: "thread_scope_get",
    input: {
      threadId: threadId ?? "",
      ...(projectId !== undefined ? { projectId } : {}),
    },
    enabled: Boolean(threadId) && enabled,
  });
}

export function useIssueQuery(instanceId: string, issueId: string, enabled = true) {
  return experimental_useRpcQuery({
    contract: rpcContract,
    method: "issue_get",
    input: { instanceId, issueId },
    enabled: Boolean(instanceId && issueId) && enabled,
  });
}

export function useIssuePreviewQuery(
  instanceId: string | null,
  issueId: string,
  enabled = true,
) {
  return experimental_useRpcQuery({
    contract: rpcContract,
    method: "issue_preview",
    input: { instanceId: instanceId ?? "", issueId },
    enabled: Boolean(instanceId && issueId) && enabled,
  });
}
