/** Popup settings in `chrome.storage.sync`. Do not rename the storage keys: users' values live there. */

/**
 * - `normal`: 下から浮上し、最上部で少し止まって消える
 * - `badge`: 右下に「ユーザー名 : リアクション」を出す
 * - `left`: 左側を揺れながら上る
 */
export const REACTION_DISPLAY_MODES = ["normal", "badge", "left"] as const;

export type ReactionDisplayMode = (typeof REACTION_DISPLAY_MODES)[number];

export const USER_NAME_MAX_LENGTH = 15;

/** react-icons (Font Awesome 6) のキー。backend の既定値と同じ。 */
export const DEFAULT_USER_ICON = "FaRegUser";

/** d-party が動く動画配信サービス。ロビーのパスの先頭（`/<service>/lobby/…`）と同じ。 */
export type StreamingService = "anime-store" | "dmm-tv";

/** `value` が対応サービスの slug か（backend から届く値を確かめる）。 */
export function isStreamingService(value: unknown): value is StreamingService {
  return value === "anime-store" || value === "dmm-tv";
}

export interface Settings {
  /** dアニメストアのページで d-party を使うか（ボタン・サイドバー・ロビーからの遷移）。 */
  enableAnimeStore: boolean;
  /** DMM TV のページで d-party を使うか。 */
  enableDmmTv: boolean;
  autoAnotherTab: boolean;
  autoUserNameDecision: boolean;
  enablePictureInPicture: boolean;
  hideReaction: boolean;
  /** 他の人から届いたエフェクト（画面全体の演出）を出さない。 */
  hideEffect: boolean;
  hideReactionIcon: boolean;
  selfNotification: boolean;
  reactionDisplay: ReactionDisplayMode;
  /** 追加したエクストラリアクションの id（既定の 5 種は含めない）。 */
  extraReactions: string[];
  userName: string;
  /** react-icons (Font Awesome 6) のキー（例: "FaCat"）。 */
  userIcon: string;
}

export const DEFAULT_SETTINGS: Settings = {
  enableAnimeStore: true,
  enableDmmTv: true,
  autoAnotherTab: true,
  autoUserNameDecision: false,
  enablePictureInPicture: true,
  hideReaction: false,
  hideEffect: false,
  hideReactionIcon: false,
  selfNotification: false,
  reactionDisplay: "normal",
  extraReactions: [],
  userName: "ユーザー",
  userIcon: DEFAULT_USER_ICON,
};

export const STORAGE_KEYS = {
  enableAnimeStore: "enable_anime_store",
  enableDmmTv: "enable_dmm_tv",
  autoAnotherTab: "auto_another_tab",
  autoUserNameDecision: "auto_user_name_decision",
  enablePictureInPicture: "enable_picture_in_picture",
  hideReaction: "hide_reaction",
  hideEffect: "hide_effect",
  hideReactionIcon: "hide_reaction_icon",
  selfNotification: "self_notification",
  reactionDisplay: "reaction_display",
  extraReactions: "extra_reactions",
  userName: "user_name",
  userIcon: "user_icon",
} as const satisfies Record<keyof Settings, string>;

/** そのサービスで d-party を使う設定か。 */
export function isServiceEnabled(
  settings: Pick<Settings, "enableAnimeStore" | "enableDmmTv">,
  service: StreamingService,
): boolean {
  return service === "dmm-tv"
    ? settings.enableDmmTv
    : settings.enableAnimeStore;
}
