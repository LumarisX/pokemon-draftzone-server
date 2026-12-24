export interface ErrorDefinition {
  code: string;
  status: number;
  message: string;
}

export const ErrorCodes = {
  LEAGUE: {
    NOT_FOUND: {
      code: "LR-001",
      status: 404,
      message: "League not found",
    },
    CREATION_RESTRICTED: {
      code: "LR-002",
      status: 403,
      message:
        "Creating leagues is in beta. Ask in the DraftZone Discord for access.",
    },
    NOT_OWNER: {
      code: "LR-004",
      status: 403,
      message: "Only the league owner can do this.",
    },
    NOT_ORGANIZER: {
      code: "LR-005",
      status: 403,
      message: "Only the league's organizers can do this.",
    },
    ORGANIZER_INVITE_INVALID: {
      code: "LR-006",
      status: 404,
      message:
        "This organizer invite is invalid, has expired, or has already been used.",
    },
    ORGANIZER_INVITE_LIMIT: {
      code: "LR-007",
      status: 400,
      message:
        "This league has too many pending organizer invites. Revoke one before creating another.",
    },
    ALREADY_ORGANIZER: {
      code: "LR-008",
      status: 400,
      message: "You already organize this league.",
    },
    ORGANIZER_NOT_FOUND: {
      code: "LR-009",
      status: 404,
      message: "That person is not an organizer of this league.",
    },
    ORGANIZER_IS_OWNER: {
      code: "LR-010",
      status: 400,
      message: "The league owner is always an organizer.",
    },
    NOT_DELETABLE: {
      code: "LR-011",
      status: 409,
      message:
        "A season in this league has started drafting, so the league can't be deleted.",
    },
    OWNERSHIP_CHANGED: {
      code: "LR-012",
      status: 409,
      message: "This league's organizers changed. Reload and try again.",
    },
  },
  TEAM: {
    NOT_FOUND: {
      code: "LR-TEAM-001",
      status: 404,
      message: "Team not found",
    },
    NOT_IN_POOL: {
      code: "LR-TEAM-004",
      status: 404,
      message: "Team not found in this pool",
    },
  },
  DRAFT: {
    NOT_YOUR_TURN: {
      code: "DR-001",
      status: 400,
      message: "It is not this team's turn to draft.",
    },
    NOT_FOUND: {
      code: "DR-005",
      status: 404,
      message: "Draft not found",
    },
    INVALID_POKEMON: {
      code: "DR-002",
      status: 400,
      message: "Invalid Pokemon selection",
    },
    ALREADY_DRAFTED: {
      code: "DR-003",
      status: 400,
      message: "This Pokemon has already been drafted",
    },
    DRAFT_COMPLETE: {
      code: "DR-004",
      status: 400,
      message: "Draft is already complete",
    },
    TEAM_ID_NOT_FOUND: {
      code: "DR-006",
      status: 404,
      message: "Team not found in draft.",
    },
    INVALID_STATE: {
      code: "DR-008",
      status: 400,
      message: "Invalid draft state",
    },
    INVALID_NAME: {
      code: "DR-010",
      status: 400,
      message: "League name must contain at least one letter or number",
    },
    DUPLICATE_NAME: {
      code: "DR-011",
      status: 409,
      message: "You already have a draft with this league name",
    },
    CHANGED: {
      code: "DR-013",
      status: 409,
      message:
        "The draft changed while this pick was being made. Refresh and try again.",
    },
    SLUG_GENERATION_FAILED: {
      code: "DR-012",
      status: 500,
      message: "Could not generate a unique draft URL. Please try again.",
    },
  },
  STAGE: {
    NOT_FOUND: {
      code: "STG-001",
      status: 404,
      message: "Stage not found",
    },
    INVALID_TRADE: {
      code: "STG-002",
      status: 400,
      message: "Invalid trade data",
    },
    INVALID_BRACKET: {
      code: "STG-004",
      status: 400,
      message: "Invalid bracket structure",
    },
    SEEDING_LOCKED: {
      code: "STG-006",
      status: 409,
      message:
        "This stage's seeding is certified-random and can no longer be changed",
    },
    TRADE_DEADLINE_PASSED: {
      code: "STG-008",
      status: 409,
      message: "The trade deadline for this round has passed",
    },
    TRADES_CHANGED: {
      code: "STG-009",
      status: 409,
      message: "Trades changed while this was being saved. Please try again.",
    },
    TRADE_ALREADY_PENDING: {
      code: "STG-010",
      status: 409,
      message: "This trade is already waiting for approval.",
    },
    TRADE_NOT_AGREED: {
      code: "STG-011",
      status: 409,
      message: "The other coach has to agree to this trade first.",
    },
    TRADES_OFF: {
      code: "STG-012",
      status: 403,
      message: "This tournament doesn't allow that kind of trade.",
    },
    TRADE_BREAKS_RULES: {
      code: "STG-013",
      status: 409,
      message: "This trade breaks the tournament's roster rules.",
    },
  },
  PLANNER: {
    STALE: {
      code: "PLN-001",
      status: 409,
      message: "These plans changed on another device.",
    },
    TOO_MANY: {
      code: "PLN-002",
      status: 400,
      message: "You have saved plans for too many tournaments.",
    },
  },
  SYSTEM: {
    NO_CONTEXT: {
      code: "SYS-001",
      status: 500,
      message: "Request context not initialized",
    },
    MISSING_CONTEXT: {
      code: "SYS-002",
      status: 500,
      message: "Required context data is missing",
    },
    INTERNAL_ERROR: {
      code: "SYS-003",
      status: 500,
      message: "Internal server error",
    },
    BAD_REQUEST: {
      code: "SYS-004",
      status: 400,
      message: "Bad request",
    },
    NOT_FOUND: {
      code: "SYS-005",
      status: 404,
      message: "API path not found",
    },
    RATE_LIMITED: {
      code: "SYS-006",
      status: 429,
      message: "You're doing that too often. Please wait a moment and try again.",
    },
    DATABASE_UNAVAILABLE: {
      code: "SYS-007",
      status: 503,
      message: "The database is not answering.",
    },
    PROBLEM_NOT_FOUND: {
      code: "SYS-008",
      status: 404,
      message: "That problem is no longer kept.",
    },
  },
  VALIDATION: {
    INVALID_BODY: {
      code: "VAL-001",
      status: 400,
      message: "Invalid request body",
    },
    INVALID_PARAMS: {
      code: "VAL-002",
      status: 400,
      message: "Invalid request parameters",
    },
    MISSING_FIELD: {
      code: "VAL-003",
      status: 400,
      message: "Required field is missing",
    },
  },
  AUTH: {
    UNAUTHORIZED: {
      code: "AUTH-001",
      status: 401,
      message: "Authentication required",
    },
    FORBIDDEN: {
      code: "AUTH-002",
      status: 403,
      message: "Insufficient permissions",
    },
    INVALID_TOKEN: {
      code: "AUTH-003",
      status: 401,
      message: "Invalid authentication token",
    },
  },
  LEAGUE_AD: {
    NOT_FOUND: {
      code: "LR-AD-001",
      status: 404,
      message: "League advertisement not found",
    },
    UNAUTHORIZED_ACCESS: {
      code: "LR-AD-002",
      status: 403,
      message: "You do not have permission to manage this advertisement",
    },
    INVALID_AD_DATA: {
      code: "LR-AD-003",
      status: 400,
      message: "Invalid advertisement data",
    },
  },
  TIER_LIST: {
    NOT_FOUND: {
      code: "LR-TIER-001",
      status: 404,
      message: "Tier list not found",
    },
    INVALID_DATA: {
      code: "LR-TIER-002",
      status: 400,
      message: "Invalid tier list data",
    },
    UPDATE_FAILED: {
      code: "LR-TIER-003",
      status: 500,
      message: "Failed to update tier list",
    },
    FORBIDDEN: {
      code: "LR-TIER-004",
      status: 403,
      message: "You do not have permission to edit this tier list",
    },
    STALE: {
      code: "LR-TIER-005",
      status: 409,
      message:
        "Someone else saved this tier list after you opened it. Review their changes before saving.",
    },
    IMPORT_FAILED: {
      code: "LR-TIER-010",
      status: 400,
      message: "Could not read that sheet",
    },
    LOCKED: {
      code: "LR-TIER-011",
      status: 409,
      message:
        "The draft has started, so this tier list is locked. Unlock Draft Rules to change it.",
    },
    BEHIND: {
      code: "LR-TIER-012",
      status: 409,
      message:
        "This tier list changed outside the tournament. Update to the latest version or make a copy.",
    },
    SHARED: {
      code: "LR-TIER-013",
      status: 409,
      message:
        "This tier list is used outside the tournament. Edit it anyway or make a copy.",
    },
  },

  ARCHIVE: {
    NOT_FOUND: {
      code: "AR-001",
      status: 404,
      message: "Archive not found",
    },
  },

  SPECIES: {
    NOT_FOUND: {
      code: "SPC-001",
      status: 404,
      message: "Species not found",
    },
  },
  USER: {
    NOT_FOUND: {
      code: "USR-001",
      status: 404,
      message: "User not found",
    },
    INVALID_DISPLAY_NAME: {
      code: "USR-006",
      status: 400,
      message:
        "A display name is 2 to 24 characters, starts and ends with a letter or number, and may contain spaces and _ - . '",
    },
    INVALID_PROFILE: {
      code: "USR-007",
      status: 400,
      message: "That profile detail is not valid",
    },
    ACCOUNT_NOT_FOUND: {
      code: "USR-010",
      status: 404,
      message: "No account has that profile id",
    },
    SIGN_IN_BLOCKED: {
      code: "USR-011",
      status: 403,
      message: "This sign-in has been locked. Contact an admin.",
    },
    TRANSFER_SAME_ACCOUNT: {
      code: "USR-013",
      status: 400,
      message: "Choose two different accounts",
    },
    TRANSFER_NEW_ACCOUNT_BLOCKED: {
      code: "USR-014",
      status: 409,
      message: "The new account's sign-in is locked, so it can't be transferred",
    },
    TRANSFER_NEW_ACCOUNT_HAS_SIGN_INS: {
      code: "USR-015",
      status: 409,
      message: "The new account has other sign-ins attached to it",
    },
    TRANSFER_NEW_ACCOUNT_REDIRECTED: {
      code: "USR-016",
      status: 409,
      message: "The new account's sign-in already reaches a different account",
    },
    TRANSFER_NEW_ACCOUNT_NOT_EMPTY: {
      code: "USR-017",
      status: 409,
      message:
        "The new account already has data, so it can't be transferred. Merging used accounts is a manual job.",
    },
    NOTHING_TO_UNDO: {
      code: "USR-018",
      status: 404,
      message: "That account has no transfer or merge to undo",
    },
    OWNER_REQUIRED: {
      code: "USR-019",
      status: 403,
      message: "Only an owner can do that to an owner or admin account",
    },
    CANNOT_ACT_ON_SELF: {
      code: "USR-020",
      status: 400,
      message: "You can't do that to your own account",
    },
    DISCORD_NOT_CONFIGURED: {
      code: "USR-021",
      status: 503,
      message: "Connecting Discord is not set up on this server",
    },
    DISCORD_ALREADY_CONNECTED: {
      code: "USR-022",
      status: 409,
      message: "That Discord account is already connected",
    },
    DISCORD_STATE_INVALID: {
      code: "USR-023",
      status: 400,
      message: "That Discord approval expired or is not yours. Start again.",
    },
    DISCORD_EXCHANGE_FAILED: {
      code: "USR-024",
      status: 502,
      message: "Discord did not confirm the connection. Try again.",
    },
    DISCORD_SIGN_IN_CANNOT_DISCONNECT: {
      code: "USR-025",
      status: 400,
      message: "You sign in with Discord, so it can't be disconnected",
    },
    DISCORD_REQUIRED: {
      code: "USR-026",
      status: 403,
      message: "This tournament needs a connected Discord account to sign up",
    },
    MERGE_OFFER_INVALID: {
      code: "USR-028",
      status: 400,
      message: "That merge offer expired or is not yours. Connect Discord again.",
    },
    MERGE_BLOCKED: {
      code: "USR-030",
      status: 409,
      message: "These accounts can't be merged yet",
    },
    MERGE_UNDO_CONFLICT: {
      code: "USR-031",
      status: 409,
      message: "That merge can't be undone because the old account id is in use again",
    },
    DELETION_BLOCKED: {
      code: "USR-032",
      status: 409,
      message:
        "This account can't be deleted yet. Hand off or leave what is listed first.",
    },
    DELETION_IN_PROGRESS: {
      code: "USR-033",
      status: 409,
      message: "This account is already being deleted and can't be kept.",
    },
    ROLE_OWNER_REQUIRED: {
      code: "USR-034",
      status: 403,
      message: "Only an owner can grant or remove the admin and dev roles",
    },
  },
  MOVE: {
    NOT_FOUND: {
      code: "MOV-001",
      status: 404,
      message: "Move not found",
    },
  },
  MATCHUP: {
    NOT_FOUND: {
      code: "MU-001",
      status: 404,
      message: "Matchup not found",
    },
    NOT_PARTICIPANT: {
      code: "MU-002",
      status: 403,
      message: "Only this matchup's coaches and the organizers can do that",
    },
    NO_REPORT: {
      code: "MU-003",
      status: 404,
      message: "This matchup has no submitted result to review",
    },
    REPORTING_DISABLED: {
      code: "MU-004",
      status: 403,
      message: "This tournament has coach result reporting turned off",
    },
    ALREADY_APPROVED: {
      code: "MU-005",
      status: 409,
      message:
        "This result has already been approved. Ask an organizer to correct it.",
    },
    NOT_ON_ROSTER: {
      code: "MU-006",
      status: 400,
      message:
        "This result lists a Pokémon that isn't on that team's roster for this round",
    },
    ROSTERS_HIDDEN: {
      code: "MU-007",
      status: 403,
      message: "Rosters are hidden until this pool's draft is finished.",
    },
    REPORT_CHANGED: {
      code: "MU-008",
      status: 409,
      message:
        "This result changed while you were looking at it. Check the latest report before deciding.",
    },
    KO_NOT_IN_GAME: {
      code: "MU-009",
      status: 400,
      message: "A KO names a Pokémon that wasn't in that game.",
    },
    FORFEIT_REASON_REQUIRED: {
      code: "MU-010",
      status: 400,
      message: "A forfeit needs a reason.",
    },
    REPLAYS_REQUIRED: {
      code: "MU-011",
      status: 400,
      message: "Every game needs a replay link in this tournament.",
    },
    CANNOT_APPROVE: {
      code: "MU-012",
      status: 403,
      message: "Only an organizer can approve this result.",
    },
    OPPONENT_REPORTED: {
      code: "MU-013",
      status: 409,
      message:
        "Your opponent already reported this match. Dispute it if it's wrong.",
    },
    ALREADY_DISPUTED: {
      code: "MU-014",
      status: 409,
      message: "This result is already disputed. An organizer will decide.",
    },
  },
  CHAT: {
    FORBIDDEN: {
      code: "CH-001",
      status: 403,
      message: "You do not have access to this conversation",
    },
    MESSAGE_NOT_FOUND: {
      code: "CH-002",
      status: 404,
      message: "Message not found",
    },
    TARGET_REQUIRED: {
      code: "CH-003",
      status: 400,
      message: "This chat channel needs a target",
    },
    DISABLED: {
      code: "CH-004",
      status: 403,
      message: "This chat is turned off for this tournament",
    },
    CANNOT_REPORT_OWN: {
      code: "CH-005",
      status: 400,
      message: "You can't report your own message",
    },
    REPORT_NOT_FOUND: {
      code: "CH-006",
      status: 404,
      message: "Report not found",
    },
  },
  REPLAY: {
    INVALID_URL: {
      code: "RA-001",
      status: 400,
      message: "Invalid replay URL format",
    },
    FETCH_FAILED: {
      code: "RA-002",
      status: 500,
      message: "Failed to fetch replay data",
    },
    PARSE_FAILED: {
      code: "RA-003",
      status: 500,
      message: "Failed to parse replay",
    },
  },
  PARAMS: {
    REQUIRED: {
      code: "PARAM-001",
      status: 400,
      message: "Required parameter is missing",
    },
  },
  RULESET: {
    NOT_FOUND: {
      code: "RUL-001",
      status: 400,
      message: "Ruleset not found",
    },
  },
  FORMAT: {
    NOT_FOUND: {
      code: "FMT-001",
      status: 400,
      message: "Format not found",
    },
  },
  FILE: {
    SERVICE_UNAVAILABLE: {
      code: "FILE-001",
      status: 503,
      message: "File upload service is not configured",
    },
    INVALID_METADATA: {
      code: "FILE-002",
      status: 400,
      message: "Invalid file metadata",
    },
    NOT_FOUND: {
      code: "FILE-003",
      status: 404,
      message: "File not found",
    },
    TOO_LARGE: {
      code: "FILE-004",
      status: 400,
      message: "That file is too large",
    },
  },
  TEAM_IDENTITY: {
    NOT_FOUND: {
      code: "TID-001",
      status: 404,
      message: "That team is not in your list",
    },
    NAME_TAKEN: {
      code: "TID-002",
      status: 409,
      message: "You already have a team with that name and logo",
    },
  },
  TOURNAMENT: {
    NOT_FOUND: {
      code: "TRN-006",
      status: 404,
      message: "Tournament not found",
    },
    SIGNUP_CLOSED: {
      code: "TRN-007",
      status: 400,
      message: "Sign-ups for this tournament are closed",
    },
    ALREADY_SIGNED_UP: {
      code: "TRN-008",
      status: 400,
      message: "You are already signed up for this tournament",
    },
    COACH_NOT_FOUND: {
      code: "TRN-009",
      status: 404,
      message: "Coach not found",
    },
    COACH_HAS_MATCHES: {
      code: "TRN-010",
      status: 400,
      message:
        "This team has already played matches. Set their status to dropped instead of removing them.",
    },
    INVITE_REQUIRED: {
      code: "TRN-016",
      status: 403,
      message: "This tournament is invite-only. You need an invite link to sign up.",
    },
    FULL: {
      code: "TRN-017",
      status: 400,
      message:
        "This tournament is already at its team limit. Raise the limit or waitlist this applicant.",
    },
    ASSIGNMENT_TEAMS_NOT_FOUND: {
      code: "TRN-018",
      status: 400,
      message:
        "Some sign-ups no longer belong to this tournament, so nothing was saved. Reload the page and try again.",
    },
    APPLICATION_HAS_TEAM: {
      code: "TRN-019",
      status: 400,
      message:
        "This applicant is already on a team. Set the team to dropped instead.",
    },
    POOL_NOT_FOUND: {
      code: "TRN-020",
      status: 404,
      message: "Pool not found in this tournament",
    },
    COPY_SOURCE_INVALID: {
      code: "TRN-021",
      status: 400,
      message: "Settings can only be copied from a tournament in this league.",
    },
    CREATION_RESTRICTED: {
      code: "TRN-022",
      status: 403,
      message:
        "Creating tournaments is in beta. Ask in the DraftZone Discord for access.",
    },
    ACTIVE_LIMIT: {
      code: "TRN-023",
      status: 400,
      message:
        "You already run the maximum number of active tournaments. Archive one to create another.",
    },
    INVALID_SETTINGS: {
      code: "TRN-003",
      status: 400,
      message: "Invalid tournament settings",
    },
    TIER_LIST_REQUIRED: {
      code: "TRN-004",
      status: 409,
      message: "Attach a tier list before doing this",
    },
    COMPLETED: {
      code: "TRN-005",
      status: 409,
      message: "This tournament is completed and can no longer be changed",
    },
    RANKING_TEAM_NOT_GRADABLE: {
      code: "TRN-025",
      status: 400,
      message: "That team can't be graded until its draft is finished",
    },
    SETTINGS_LOCKED: {
      code: "TRN-026",
      status: 409,
      message: "These settings are locked. Unlock the section to change them",
    },
    RANKINGS_LOCKED: {
      code: "TRN-027",
      status: 409,
      message: "Power rankings locked when the season's first result came in",
    },
    DISCORD_UNREACHABLE: {
      code: "TRN-028",
      status: 502,
      message: "Could not reach your Discord server. Try again.",
    },
    WRONG_PHASE: {
      code: "TRN-029",
      status: 409,
      message: "The tournament isn't at the right stage for that",
    },
    PHASE_BLOCKED: {
      code: "TRN-030",
      status: 409,
      message: "The tournament isn't ready to move on yet",
    },
    NOT_DELETABLE: {
      code: "TRN-031",
      status: 409,
      message:
        "This tournament has started drafting, so it can't be deleted.",
    },
    APPLICATION_NOT_WITHDRAWABLE: {
      code: "TRN-032",
      status: 409,
      message:
        "Only a pending or waitlisted sign-up can be withdrawn. Ask an organizer to drop your team instead.",
    },
    TEAM_ALREADY_LEFT: {
      code: "TRN-033",
      status: 409,
      message: "Your team has already left this tournament.",
    },
    REJOIN_NOT_ALLOWED: {
      code: "TRN-034",
      status: 409,
      message:
        "You can only rejoin a tournament you left yourself, while sign-ups are open. Ask an organizer instead.",
    },
    PRIVATE: {
      code: "TRN-036",
      status: 403,
      message: "This tournament is private. Ask an organizer for the invite link.",
    },
    INVALID_INVITE: {
      code: "TRN-037",
      status: 404,
      message: "This invite link is invalid or has been replaced.",
    },
    PRIMARY_COACH_ONLY: {
      code: "TRN-035",
      status: 403,
      message: "Only the team's main coach can do this.",
    },
    LEAVE_REASON_REQUIRED: {
      code: "TRN-036",
      status: 400,
      message: "Say why you're leaving so the organizers know.",
    },
    DROP_REASON_REQUIRED: {
      code: "TRN-037",
      status: 400,
      message: "Give a reason for each team you drop.",
    },
  },
  TEAMBUILDER: {
    TEAM_NOT_FOUND: {
      code: "TB-001",
      status: 404,
      message: "Team not found",
    },
    TOO_MANY_SETS: {
      code: "TB-002",
      status: 400,
      message: "Team has too many Pokemon",
    },
  },
} as const;
