/**
 * Audit logger for sensitive operations.
 *
 * Emits structured log entries via the server logger with a dedicated
 * "audit" namespace so they can be filtered, forwarded to Abbacchio,
 * and reviewed independently from application logs.
 */

import { log } from './logger.js';

export type AuditAction =
  | 'user.create'
  | 'user.delete'
  /** The runners and registration tokens of a removed or banned account ended. */
  | 'user.access_revoked'
  | 'user.login'
  | 'user.login_failed'
  | 'user.password_change'
  | 'token.create'
  | 'token.revoke'
  | 'pat.created'
  | 'pat.revoked'
  | 'pat.rejected'
  /** A personal API token started a thread (`POST /api/v1/threads`). */
  | 'pat.thread_created'
  /** An agent started a thread in another project of its owner (`data:spawn_thread`). */
  | 'agent.thread_spawned'
  /** An agent asked to start a thread on another of its owner's runners, and what came of it. */
  | 'spawn_request.created'
  | 'spawn_request.approved'
  | 'spawn_request.declined'
  | 'spawn_request.expired'
  | 'runner.register'
  | 'runner.register_sandbox'
  | 'infra.connection_added'
  | 'infra.connection_removed'
  | 'infra.sandbox_provisioned'
  | 'infra.project_sandbox_set'
  | 'factory.settings_set'
  | 'factory.disabled_access_lost'
  /** An automation was turned off: its owner lost the account or the project. */
  | 'automation.disabled_access_lost'
  /** A member turned on an automation of the repository, or approved its changed check. */
  | 'automation.check_approved'
  /** An invite link was refused: its creator can no longer grant its role. */
  | 'invite.creator_lost_authority'
  | 'factory.run_stopped'
  | 'factory.run_retried'
  | 'factory.run_split'
  | 'factory.merge_approved'
  | 'factory.finding_dismissed'
  | 'factory.spec_approved'
  | 'factory.spec_reopened'
  | 'factory.lint_cleanup_marked'
  | 'factory.change_kind_set'
  | 'factory.run_marked_done'
  | 'factory.run_put_on_hold'
  | 'factory.run_released'
  | 'factory.superseded_pr_closed'
  | 'factory.approval_requested'
  | 'factory.approval_declined'
  | 'factory.agent_tool_refused'
  | 'factory.issues_sent'
  | 'factory.queue_ci_proposed'
  | 'factory.queue_cleared'
  | 'factory.stopped_all'
  /** A schedule trigger of a factory was saved or removed, or a flow started without an issue. */
  | 'factory.trigger_saved'
  | 'factory.trigger_removed'
  | 'factory.flow_started'
  | 'factory.incident_closed'
  | 'factory.account_limit_resumed'
  | 'factory.lane_removed'
  | 'factory.lane_sync_requested'
  | 'factory.lane_branches_changed'
  | 'factory.lane_finished'
  | 'factory.webhook_refused'
  | 'infra.project_sandbox_cleared'
  | 'runner.remove'
  | 'runner.enroll_approved'
  | 'runner.enroll_rejected'
  | 'invite.create'
  | 'invite.accept'
  | 'invite.revoke'
  | 'project.create'
  | 'project.delete'
  | 'org.create'
  | 'org.delete'
  | 'settings.update'
  /** Session rejected by middleware (missing/invalid cookie, unparseable session). */
  | 'auth.session_rejected'
  /** Session role unexpected; coerced to least-privileged 'user' (H8 fallback). */
  | 'auth.role_coerced'
  /** Request carrying an unauthorized runner secret or token was rejected. */
  | 'auth.runner_rejected'
  /** Runner-scoped resource access refused because runner.userId ≠ requester/owner. */
  | 'authz.cross_tenant_refused'
  /** A runner asked for data of a project outside its scope (project-runner-binding). */
  | 'runner.scope_denied'
  /** The runner of a project was changed (project-runner-binding). */
  | 'project.runner_binding_changed'
  /** A `steer` sharee's allow-listed request was routed to the thread OWNER's
   *  runner — the single intentional exception to runner isolation
   *  (thread-sharing-steer). */
  | 'share.steer_delegation'
  /** A sandbox thread got a repository-scoped GitHub App token (sandbox-github-app-tokens). */
  | 'github.sandbox_token_issued'
  /** A sandbox thread's GitHub App token request was refused. */
  | 'github.sandbox_token_refused'
  /** A user connected or disconnected their own GitHub account (github-app-one-click-connect). */
  | 'github.connected'
  | 'github.disconnected'
  /** GitHub ended a user's connection: revoked there, or its renewal refused. */
  | 'github.connection_ended'
  /** A return from GitHub that this user did not start, or that was used or expired. */
  | 'github.connection_refused'
  /** A member signed in to, or out of, an MCP server of a project (mcp-sign-in-for-every-agent). Never carries a token. */
  | 'mcp.signed_in'
  | 'mcp.signed_out'
  /** The sign-in's authorization server or MCP server refused it: the member signs in again. */
  | 'mcp.connection_ended'
  /** A runner asked for a thread's MCP sign-ins and was refused. */
  | 'mcp.connection_refused'
  /** A project secret was created or changed (project-secrets). Never carries the value. */
  | 'secret.set'
  | 'secret.delete'
  /** A thread's project secrets were handed to the runner that starts its agent. */
  | 'secret.delivered'
  /** A runner asked for a thread's project secrets and was refused. */
  | 'secret.delivery_refused'
  /** An agent asked its thread's owner for a secret (agent-secret-requests). Never carries a value. */
  | 'secret_request.created'
  | 'secret_request.reasked'
  | 'secret_request.file_reused'
  | 'secret_request.answered'
  | 'secret_request.declined'
  | 'secret_request.expired'
  /** A pending request was cancelled: the agent asked for the same name with the other delivery. */
  | 'secret_request.superseded'
  /** An answered `file` request's value was handed to the thread's runner. */
  | 'secret_request.delivered'
  | 'secret_request.refused'
  /** An artifact or one of its links was made or removed (form-artifacts). Never carries a link token. */
  | 'artifact.created'
  | 'artifact.deleted'
  | 'artifact.link_created'
  | 'artifact.link_revoked'
  /** ADMIN_PASSWORD env failed the password policy on first-run bootstrap. */
  | 'auth.weak_admin_password_rejected';

/** A value of an audit record's metadata: what the log transports serialize. */
export type AuditMetaValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number)[];

/** Structured metadata of an audit record, spread into the log entry. */
export type AuditMeta = Record<string, AuditMetaValue>;

interface AuditEntry {
  action: AuditAction;
  /** The user performing the action (null for unauthenticated actions like failed login). */
  actorId: string | null;
  /** Human-readable description. */
  detail?: string;
  /** Structured metadata. */
  meta?: AuditMeta;
}

/**
 * Record an auditable event.
 * Always logged at "info" level so it persists in file rotation and Abbacchio.
 */
export function audit(entry: AuditEntry): void {
  log.info(`[AUDIT] ${entry.action}`, {
    namespace: 'audit',
    action: entry.action,
    actorId: entry.actorId,
    detail: entry.detail,
    ...entry.meta,
  });
}
