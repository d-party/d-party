/** `public/img/docs/` のスクリーンショット。架空のデータで撮影している。 */
export const DOC_IMAGES = {
  "badge-states": {
    src: "/img/docs/badge-states.webp",
    width: 704,
    height: 480,
  },
  "lobby-checking": {
    src: "/img/docs/lobby-checking.webp",
    width: 2048,
    height: 1152,
  },
  "lobby-fixed-empty": {
    src: "/img/docs/lobby-fixed-empty.webp",
    width: 2048,
    height: 1600,
  },
  "lobby-fixed-idle": {
    src: "/img/docs/lobby-fixed-idle.webp",
    width: 2048,
    height: 1600,
  },
  "lobby-no-extension": {
    src: "/img/docs/lobby-no-extension.webp",
    width: 2048,
    height: 1152,
  },
  "lobby-not-found": {
    src: "/img/docs/lobby-not-found.webp",
    width: 2048,
    height: 1152,
  },
  "options-fixed-rooms": {
    src: "/img/docs/options-fixed-rooms.webp",
    width: 2048,
    height: 1480,
  },
  "options-settings": {
    src: "/img/docs/options-settings.webp",
    width: 2048,
    height: 1800,
  },
  "player-collapsed": {
    src: "/img/docs/player-collapsed.webp",
    width: 2560,
    height: 1440,
  },
  "player-controls": {
    src: "/img/docs/player-controls.webp",
    width: 1920,
    height: 220,
  },
  "player-create": {
    src: "/img/docs/player-create.webp",
    width: 2560,
    height: 1440,
  },
  "player-deleted": {
    src: "/img/docs/player-deleted.webp",
    width: 2560,
    height: 1440,
  },
  "player-failed": {
    src: "/img/docs/player-failed.webp",
    width: 2560,
    height: 1440,
  },
  "player-guest-joined": {
    src: "/img/docs/player-guest-joined.webp",
    width: 2560,
    height: 1440,
  },
  "player-joined": {
    src: "/img/docs/player-joined.webp",
    width: 2560,
    height: 1440,
  },
  "player-one-way-guest": {
    src: "/img/docs/player-one-way-guest.webp",
    width: 2560,
    height: 1440,
  },
  "player-room-created": {
    src: "/img/docs/player-room-created.webp",
    width: 2560,
    height: 1440,
  },
  "player-watching": {
    src: "/img/docs/player-watching.webp",
    width: 2560,
    height: 1440,
  },
  "popup-announcements": {
    src: "/img/docs/popup-announcements.webp",
    width: 720,
    height: 1200,
  },
  "popup-enable-settings": {
    src: "/img/docs/popup-enable-settings.webp",
    width: 720,
    height: 1196,
  },
  "popup-fixed-rooms": {
    src: "/img/docs/popup-fixed-rooms.webp",
    width: 720,
    height: 1196,
  },
  "popup-info": { src: "/img/docs/popup-info.webp", width: 720, height: 1196 },
  "popup-profile-edit": {
    src: "/img/docs/popup-profile-edit.webp",
    width: 720,
    height: 1196,
  },
  "popup-reactions": {
    src: "/img/docs/popup-reactions.webp",
    width: 720,
    height: 1196,
  },
  "popup-settings": {
    src: "/img/docs/popup-settings.webp",
    width: 720,
    height: 1196,
  },
  "popup-stats": {
    src: "/img/docs/popup-stats.webp",
    width: 720,
    height: 1196,
  },
  "popup-sync-settings": {
    src: "/img/docs/popup-sync-settings.webp",
    width: 720,
    height: 1976,
  },
  "popup-utility-settings": {
    src: "/img/docs/popup-utility-settings.webp",
    width: 720,
    height: 1196,
  },
  "reaction-badge": {
    src: "/img/docs/reaction-badge.webp",
    width: 2560,
    height: 1440,
  },
  "reaction-left": {
    src: "/img/docs/reaction-left.webp",
    width: 2560,
    height: 1440,
  },
  "reaction-normal": {
    src: "/img/docs/reaction-normal.webp",
    width: 2560,
    height: 1440,
  },
  "sidebar-announcement": {
    src: "/img/docs/sidebar-announcement.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-control-owner": {
    src: "/img/docs/sidebar-control-owner.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-create-settings": {
    src: "/img/docs/sidebar-create-settings.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-delete-hold": {
    src: "/img/docs/sidebar-delete-hold.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-fixed-create": {
    src: "/img/docs/sidebar-fixed-create.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-fixed-picker": {
    src: "/img/docs/sidebar-fixed-picker.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-header": {
    src: "/img/docs/sidebar-header.webp",
    width: 640,
    height: 96,
  },
  "sidebar-history": {
    src: "/img/docs/sidebar-history.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-share-timer": {
    src: "/img/docs/sidebar-share-timer.webp",
    width: 640,
    height: 1440,
  },
  "sidebar-users": {
    src: "/img/docs/sidebar-users.webp",
    width: 640,
    height: 1440,
  },
  "store-episode-list": {
    src: "/img/docs/store-episode-list.webp",
    width: 2200,
    height: 1200,
  },
  "timer-popup": { src: "/img/docs/timer-popup.webp", width: 760, height: 560 },
  timer: { src: "/img/docs/timer.webp", width: 2048, height: 1152 },
} as const satisfies Record<
  string,
  { src: string; width: number; height: number }
>;

export type DocImageName = keyof typeof DOC_IMAGES;
