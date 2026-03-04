import { AuthTokens, extractCsrfFromHtml, extractSessionIdFromHtml } from "./auth.js";
import { ArtifactsAPI } from "./api/artifacts.js";
import { ChatAPI } from "./api/chat.js";
import { NotebooksAPI } from "./api/notebooks.js";
import { NotesAPI } from "./api/notes.js";
import { ResearchAPI } from "./api/research.js";
import { SettingsAPI } from "./api/settings.js";
import { SharingAPI } from "./api/sharing.js";
import { SourcesAPI } from "./api/sources.js";
import { ClientCore, DEFAULT_CONNECT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS } from "./core.js";
import { isGoogleAuthRedirect } from "./url-utils.js";

export class NotebookLMClient {
  readonly notebooks: NotebooksAPI;
  readonly sources: SourcesAPI;
  readonly chat: ChatAPI;
  readonly notes: NotesAPI;
  readonly artifacts: ArtifactsAPI;
  readonly research: ResearchAPI;
  readonly settings: SettingsAPI;
  readonly sharing: SharingAPI;
  private core: ClientCore;

  constructor(
    auth: AuthTokens,
    options: {
      timeoutMs?: number;
      connectTimeoutMs?: number;
    } = {},
  ) {
    this.core = new ClientCore(auth, {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      refreshCallback: () => this.refreshAuth(),
    });

    this.notebooks = new NotebooksAPI(this.core);
    this.sources = new SourcesAPI(this.core);
    this.notes = new NotesAPI(this.core);
    this.artifacts = new ArtifactsAPI(this.core, this.notes);
    this.chat = new ChatAPI(this.core);
    this.research = new ResearchAPI(this.core);
    this.settings = new SettingsAPI(this.core);
    this.sharing = new SharingAPI(this.core);
  }

  static async fromStorage(
    path?: string,
    options: {
      timeoutMs?: number;
      connectTimeoutMs?: number;
    } = {},
  ): Promise<NotebookLMClient> {
    const auth = await AuthTokens.fromStorage(path);
    return new NotebookLMClient(auth, options);
  }

  get auth(): AuthTokens {
    return this.core.auth;
  }

  get isConnected(): boolean {
    return this.core.isOpen;
  }

  async open(): Promise<this> {
    await this.core.open();
    return this;
  }

  async close(): Promise<void> {
    await this.core.close();
  }

  async refreshAuth(): Promise<AuthTokens> {
    const response = await fetch("https://notebooklm.google.com/", {
      method: "GET",
      headers: {
        Cookie: this.core.auth.cookieHeader,
      },
      redirect: "follow",
    });

    if (!response.ok) {
      throw new Error(`Token refresh failed with HTTP ${response.status}`);
    }

    const finalUrl = response.url;
    if (isGoogleAuthRedirect(finalUrl)) {
      throw new Error("Authentication expired. Re-run login.");
    }

    const html = await response.text();
    this.core.auth.csrfToken = extractCsrfFromHtml(html, finalUrl);
    this.core.auth.sessionId = extractSessionIdFromHtml(html, finalUrl);
    this.core.updateAuthHeaders();
    return this.core.auth;
  }
}
