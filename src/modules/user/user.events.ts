export const USER_EVENTS = {
  displayNameChanged: "user.displayName.changed",
} as const;

export type DisplayNameChangedEvent = {
  accountId: string;
  previous: string;
  next: string;
};
