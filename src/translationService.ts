import * as vscode from 'vscode';

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const DEFAULT_PROMPT =
  '你是一名专业的学术翻译。请将下面的文本翻译成{targetLang}。要求：术语准确、表达符合学术写作习惯；' +
  '方法名、模型名和专有名词保留英文原文；数字、公式与引用标记保持原样。只输出译文本身，不要添加解释或前后缀：\n\n{text}';

const LANG_NAMES: Record<string, string> = {
  zh: '中文',
  en: '英文',
  ja: '日文',
  ko: '韩文',
  de: '德文',
  fr: '法文',
  es: '西班牙文',
  ru: '俄文',
  pt: '葡萄牙文',
  it: '意大利文',
};

/** Translate-only chat models (OpenAI-compatible + translation_options). */
const MT_CHAT_MODELS = /^qwen-mt-(plus|lite|flash|turbo)/;
/** qwen-mt-uni speaks the DashScope native schema and does not stream. */
const isMtUni = (model: string): boolean => model === 'qwen-mt-uni' || model.startsWith('qwen-mt-uni-');
/** English language names expected by MT translation_options / target_lang. */
const MT_LANG_NAMES: Record<string, string> = {
  zh: 'Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  ru: 'Russian',
  pt: 'Portuguese',
  it: 'Italian',
};

/** Models that support toggling the reasoning channel; translate faster with it off. */
const THINKING_CAPABLE = /^(qwen3|deepseek)/i;

export interface TranslateConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  sourceLang: string;
  targetLang: string;
  promptTemplate: string;
  temperature: number;
  timeoutMs: number;
  extraParams: Record<string, unknown>;
  autoDelayMs: number;
  concatKey: 'ctrl' | 'cmd' | 'alt' | 'none';
  autoReveal: 'first' | 'always' | 'never';
  /** File language ids where editor-selection translation is enabled. */
  editorLanguages: string[];
}

/** Single accessor for the 'magicPdfTranslate' settings section. */
export function getTranslateConfig(): TranslateConfig {
  const c = vscode.workspace.getConfiguration('magicPdfTranslate');
  return {
    enabled: c.get<boolean>('enabled') ?? true,
    baseUrl: c.get<string>('baseUrl') || DEFAULT_BASE_URL,
    model: c.get<string>('model') || 'qwen-mt-uni',
    sourceLang: c.get<string>('sourceLang') || 'auto',
    targetLang: c.get<string>('targetLang') || 'zh',
    promptTemplate: c.get<string>('promptTemplate') || DEFAULT_PROMPT,
    temperature: c.get<number>('temperature') ?? 0.2,
    timeoutMs: c.get<number>('timeoutMs') ?? 60000,
    extraParams: c.get<Record<string, unknown>>('extraParams') ?? {},
    autoDelayMs: c.get<number>('autoTranslateDelay') ?? 600,
    concatKey: c.get<TranslateConfig['concatKey']>('concatKey') ?? 'cmd',
    autoReveal: c.get<TranslateConfig['autoReveal']>('autoReveal') ?? 'first',
    editorLanguages: c.get<string[]>('editorLanguages') ?? ['markdown'],
  };
}

export interface TranslateEmitPayload {
  type: 'translateChunk' | 'translateEnd';
  chunk?: string;
  error?: string;
  errorCode?: 'missingKey' | 'timeout' | 'http' | 'network' | 'cancelled';
}

type Emit = (msg: TranslateEmitPayload) => void;

/**
 * Streams translations from an OpenAI-compatible chat completions endpoint
 * (DashScope/Bailian by default). The API key lives in SecretStorage
 * (macOS Keychain) with a DASHSCOPE_API_KEY environment fallback.
 */
export class TranslationService implements vscode.Disposable {
  public static readonly SECRET_KEY = 'magicPdfTranslate.apiKey';
  private controller?: AbortController;
  private activeEmit?: Emit;

  public constructor(
    private readonly logger: vscode.LogOutputChannel,
    private readonly secrets: vscode.SecretStorage
  ) {}

  public async setApiKey(key: string): Promise<void> {
    await this.secrets.store(TranslationService.SECRET_KEY, key);
  }

  public async apiKey(): Promise<string | undefined> {
    const stored = await this.secrets.get(TranslationService.SECRET_KEY);
    if (stored) return stored;
    const env = process.env.DASHSCOPE_API_KEY;
    return env && env.length > 0 ? env : undefined;
  }

  /** Abort the in-flight request, if any, and close its history entry. */
  public cancel(): void {
    const active = this.activeEmit;
    this.activeEmit = undefined;
    if (active) {
      try {
        active({ type: 'translateEnd', errorCode: 'cancelled' });
      } catch {
        // Listener already gone (e.g. during shutdown).
      }
    }
    this.controller?.abort();
    this.controller = undefined;
  }

  /**
   * Translate `text` and stream the result through `emit`. A newer call
   * supersedes (aborts) the previous one — last selection wins.
   */
  public async translate(text: string, cfg: TranslateConfig, emit: Emit): Promise<void> {
    this.cancel();
    if (!cfg.enabled) return;

    const apiKey = await this.apiKey();
    if (!apiKey) {
      emit({
        type: 'translateEnd',
        errorCode: 'missingKey',
        error: '未配置百炼 API Key：请在侧栏点击“设置 API Key”，或运行命令 “Magic PDF Translate: 设置百炼 API Key”。',
      });
      return;
    }

    const controller = new AbortController();
    this.controller = controller;
    this.activeEmit = emit;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, cfg.timeoutMs);

    const targetLang = LANG_NAMES[cfg.targetLang] ?? cfg.targetLang;
    const sourceLang = cfg.sourceLang === 'auto' ? '自动识别' : (LANG_NAMES[cfg.sourceLang] ?? cfg.sourceLang);
    const prompt = cfg.promptTemplate
      .replaceAll('{text}', text)
      .replaceAll('{targetLang}', targetLang)
      .replaceAll('{sourceLang}', sourceLang);

    try {
      if (isMtUni(cfg.model)) {
        await this.fetchMtUni(text, cfg, apiKey, controller, emit);
        return;
      }

      const isMtChat = MT_CHAT_MODELS.test(cfg.model);
      const requestBody: Record<string, unknown> = isMtChat
        ? {
            // 翻译专用模型：正文直给 + translation_options；提示词模板会被当作待翻内容，故不套用。
            model: cfg.model,
            messages: [{ role: 'user', content: text }],
            stream: true,
            translation_options: {
              source_lang: cfg.sourceLang === 'auto' ? 'auto' : (MT_LANG_NAMES[cfg.sourceLang] ?? cfg.sourceLang),
              target_lang: MT_LANG_NAMES[cfg.targetLang] ?? cfg.targetLang,
            },
            ...cfg.extraParams,
          }
        : {
            model: cfg.model,
            messages: [{ role: 'user', content: prompt }],
            stream: true,
            temperature: cfg.temperature,
            // 思考型通用模型默认关闭思考（extraParams 可覆盖）。
            ...(THINKING_CAPABLE.test(cfg.model) ? { enable_thinking: false } : {}),
            ...cfg.extraParams,
          };

      const response = await fetch(cfg.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        emit({
          type: 'translateEnd',
          errorCode: 'http',
          error: `HTTP ${response.status} ${response.statusText}${detail ? ` — ${detail.slice(0, 300)}` : ''}`,
        });
        return;
      }

      const body = response.body;
      if (!body) {
        // Environments without a streaming body: fall back to a single-shot parse.
        const json = (await response.json()) as { choices?: { message?: { content?: string } }[] };
        const content = json.choices?.[0]?.message?.content ?? '';
        if (content) emit({ type: 'translateChunk', chunk: content });
        emit({ type: 'translateEnd' });
        return;
      }

      const reader = (body as unknown as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex: number;
        while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const json = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
            const chunk = json.choices?.[0]?.delta?.content;
            if (chunk) emit({ type: 'translateChunk', chunk });
          } catch {
            // Partial or keep-alive payload: ignore.
          }
        }
      }
      emit({ type: 'translateEnd' });
    } catch (err) {
      if (controller.signal.aborted && !timedOut) return; // superseded or cancelled
      const message = timedOut
        ? `请求超时（${Math.round(cfg.timeoutMs / 1000)}s），可在设置中调大 magicPdfTranslate.timeoutMs。`
        : err instanceof TypeError
          ? `网络请求失败：${err.message}`
          : String(err);
      this.logger.error('Translate failed', err);
      emit({ type: 'translateEnd', errorCode: timedOut ? 'timeout' : 'network', error: message });
    } finally {
      clearTimeout(timer);
      if (this.controller === controller) this.controller = undefined;
      if (this.activeEmit === emit) this.activeEmit = undefined;
    }
  }

  /**
   * qwen-mt-uni runs on the DashScope native schema (`input.source_texts` in;
   * returns a flat business envelope) and does not support streaming, so the
   * whole translation arrives as a single chunk.
   */
  private async fetchMtUni(
    text: string,
    cfg: TranslateConfig,
    apiKey: string,
    controller: AbortController,
    emit: Emit
  ): Promise<void> {
    const response = await fetch(cfg.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        input: {
          source_texts: text,
          ...(cfg.sourceLang && cfg.sourceLang !== 'auto' ? { source_lang: cfg.sourceLang } : {}),
          target_lang: cfg.targetLang,
        },
      }),
      signal: controller.signal,
    });

    const raw = await response.text();
    if (!response.ok) {
      emit({
        type: 'translateEnd',
        errorCode: 'http',
        error: `HTTP ${response.status} ${response.statusText}${raw ? ` — ${raw.slice(0, 300)}` : ''}`,
      });
      return;
    }

    // The compatible endpoint returns the business envelope either flat
    // ({Code, Data, Success}) or wrapped in `output` — accept both.
    const json = JSON.parse(raw) as {
      code?: string;
      message?: string;
      error?: { message?: string };
      Code?: number;
      Message?: string;
      Success?: boolean;
      Data?: { TranslatedTexts?: string | string[] };
      output?: {
        Code?: number;
        Message?: string;
        Success?: boolean;
        Data?: { TranslatedTexts?: string | string[] };
      };
    };
    const envelope = json.output ?? json;
    const failed =
      json.error != null ||
      json.code != null ||
      (typeof envelope.Code === 'number' && envelope.Code !== 200) ||
      envelope.Success === false;
    if (failed) {
      const detail = json.error?.message ?? json.message ?? envelope.Message ?? 'unknown error';
      emit({
        type: 'translateEnd',
        errorCode: 'http',
        error: `${json.code ?? envelope.Code ?? 'Error'}: ${detail}`,
      });
      return;
    }

    const translated = envelope.Data?.TranslatedTexts;
    const content = Array.isArray(translated) ? translated.join('\n') : translated;
    if (content) emit({ type: 'translateChunk', chunk: content });
    emit({ type: 'translateEnd' });
  }

  public dispose(): void {
    this.cancel();
  }
}
