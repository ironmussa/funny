import type { AgentThreadModel } from '../contracts/agent-thread-models.js';
import type { AutoModelLevelChanges, AutoModelLevels } from '../contracts/auto-model.js';
import type { UtilityModelSetting } from '../contracts/profile.js';
import type {
  ThreadMessageLimitChanges,
  ThreadMessageLimits,
} from '../contracts/thread-messages.js';

// ─── Auth ────────────────────────────────────────────────

export type UserRole = 'admin' | 'user';

export interface SafeUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
}

export interface CreateUserRequest {
  username: string;
  password: string;
  displayName: string;
  role: UserRole;
}

export interface UpdateUserRequest {
  displayName?: string;
  role?: UserRole;
  password?: string;
}

// ─── Teams / Organizations ───────────────────────────────

/**
 * Better Auth org role vocabulary ('member' == canonical `contributor`).
 * The unified RBAC lattice lives in `@funny/shared/auth/roles` (`Role`,
 * `rank`, `roleLabel`, `orgRoleToRole`); migrate call sites onto it
 * (unified-rbac-grants, Phases 4/7) rather than extending this type.
 */
export type TeamRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  logo?: string | null;
  metadata?: string | null;
  createdAt: string;
}

export interface TeamMember {
  id: string;
  userId: string;
  organizationId: string;
  role: TeamRole;
  username?: string;
  displayName?: string;
  email?: string;
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  organizationId: string;
  role: TeamRole;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
  inviterId: string;
  expiresAt: string;
}

export interface TeamProject {
  teamId: string;
  projectId: string;
}

// ─── User Profile (Git Identity) ─────────────────────────

export interface UserProfile {
  id: string;
  userId: string;
  gitName: string | null;
  gitEmail: string | null;
  /** Map of provider key ID → whether a key is set (e.g. { github: true, openai: false }). */
  providerKeys: Record<string, boolean>;
  /** @deprecated Use providerKeys['github'] */
  hasGithubToken: boolean;
  /** @deprecated Use providerKeys['assemblyai'] */
  hasAssemblyaiKey: boolean;
  setupCompleted: boolean;
  defaultEditor: string | null;
  useInternalEditor: boolean | null;
  terminalShell: string | null;
  toolPermissions: Record<string, string> | null;
  theme: string | null;
  /** Model for helper generations (thread recap, commit message); null = the default. */
  utilityModel: UtilityModelSetting | null;
  /** Whether a recap card is shown when the user comes back to a thread. */
  threadRecapEnabled: boolean;
  /** Minutes the user must be away from a thread before a recap is offered. */
  threadRecapMinAbsenceMinutes: number;
  /**
   * Whether this user's agents may operate the desktop apps of their own
   * computer (`funny_desktop`). Off until the user turns it on.
   */
  desktopToolsEnabled: boolean;
  /**
   * Whether funny captures the screen after each desktop action, to show it in
   * the desktop panel. On by default; the agent never sees these captures.
   */
  desktopFramesEnabled: boolean;
  /**
   * Whether agent-desktop draws the agent's cursor, the element it acts on and
   * what it is doing on the user's own screen. On by default; it sends no input.
   */
  desktopCursorEnabled: boolean;
  /**
   * Whether the user's agents may run a desktop action headed, with the user's
   * real mouse and keyboard, after the headless one was refused. Off by default.
   */
  desktopHeadedEnabled: boolean;
  /**
   * How many Android emulators may run at once on the user's runner before an
   * agent that wants one waits in line (openspec `device-emulator-queue`).
   */
  deviceMaxEmulators: number;
  /** The limits on the messages the user's threads send each other (openspec `thread-to-thread-messages`). */
  threadMessageLimits: ThreadMessageLimits;
  /** The models the user's agents may choose for a thread they start; null = the default list. */
  agentThreadModels: AgentThreadModel[] | null;
  /** The model of each level of the automatic model. */
  autoModelLevels: AutoModelLevels;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateProfileRequest {
  gitName?: string;
  gitEmail?: string;
  /** Set or clear a provider key by canonical ID. Value is plaintext; null clears it. */
  providerKey?: { id: string; value: string | null };
  /** @deprecated Use providerKey: { id: 'github', value } */
  githubToken?: string | null;
  /** @deprecated Use providerKey: { id: 'assemblyai', value } */
  assemblyaiApiKey?: string | null;
  setupCompleted?: boolean;
  defaultEditor?: string;
  useInternalEditor?: boolean;
  terminalShell?: string;
  toolPermissions?: Record<string, string>;
  theme?: string;
  /** null clears the setting back to the default utility model. */
  utilityModel?: UtilityModelSetting | null;
  threadRecapEnabled?: boolean;
  threadRecapMinAbsenceMinutes?: number;
  desktopToolsEnabled?: boolean;
  desktopFramesEnabled?: boolean;
  desktopCursorEnabled?: boolean;
  desktopHeadedEnabled?: boolean;
  deviceMaxEmulators?: number;
  /** Only the limits that change. */
  threadMessageLimits?: ThreadMessageLimitChanges;
  /** The whole list. */
  agentThreadModels?: AgentThreadModel[];
  /** Only the levels to change; null gives one its default back. */
  autoModelLevels?: AutoModelLevelChanges;
}
