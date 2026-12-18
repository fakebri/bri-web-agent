/**
 * Pure network telemetry helpers for Gemini Web:
 * 1. Calibrated Gemini SentencePiece token estimator (CJK / ASCII prose / code / digits)
 * 2. Structured `hNvQHb` conversation history parser (deduplicates user prompt, thoughts, tools, response)
 * 3. Task-mode `processSession` WebChannel Base64-Protobuf UTF-8 text extractor
 */

const URL_OR_DATA_RE =
  /^(https?:\/\/|\/\/[a-z0-9.-]+\/|\/_\/BardChatUi\/|data:[a-z0-9/+.-]+;base64,)/i;
const OPAQUE_ID_RE =
  /^(?:(?:c|r|rc|boq)_[A-Za-z0-9_-]{6,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z0-9_]{3,48}|(?:zh|en)(?:-[A-Z]{2})?|wrb\.fr|noop|refresh|4 Neon|gemini-[a-z0-9.-]+)$/i;
const BASE64_BLOB_RE = /^[A-Za-z0-9+/=_-]{28,}$/;
const CLASSIFIER_NOISE_RE =
  /^(?:SWML_DESCRIPTION_|FEATURE_MODE_|Academic - |Creative - |Daily Life |Casual Interaction|Casual Topic|Information Gathering|Multimodal Generation|Output (?:List|Outline|Table|Citations|Format)|Change (?:Length|Ordering|Structure|Tone)|Factual \/ Logical|Attribute-Specific|Pushback |Constraint Re-Statement|Exact Resubmission|Expand \/ Elaborate|Writing (?:&|From)|Code (?:Debugging|Explanation|Generation|- Other)|Text (?:Analysis|Extraction|Summarization)|Translation|Image (?:Edit|Generation|Understanding)|Video Generation|Audio Generation|Visual Referencing|Task Planning|Procedural Instruction|Proofreading|Simple (?:Pleasantries|Search)|Subjective Rewrite|Synthesize Broad|Adopt Persona|Emotional Support|General Info Seeking|Financial|Finance \/|HR \/|Marketing &|Meals \/|Media \/|News \/|Personal Finance|Professional -|Sales \/|School Work|Social \/|Troubleshoot Issues|Action Execution|Advice & Opinion|Analyze Image|Device \/ App|Find Image|Mathematical Reasoning|Reasoning & Games|Share Sentiment|Life Organizer|Lifelong Learning)/;

/**
 * Calibrated token estimator modeled on Gemini's 256k SentencePiece vocabulary:
 * - CJK ideographs: ~0.72 tok/char (common 2-char Chinese words often merge into 1 token)
 * - ASCII letters: ~0.24 tok/char (~4.2 chars per token)
 * - Digits: ~0.85 tok/char (Gemini tokenizes numbers near 1 digit/token)
 * - Code/JSON punctuation: ~0.62 tok/char
 * - Newlines: ~0.4 tok
 */
export function estimateGeminiTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let alpha = 0;
  let digits = 0;
  let punct = 0;
  let newlines = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      newlines++;
    } else if (code <= 32) {
      // spaces/tabs fold into adjacent SentencePiece tokens
    } else if (code >= 48 && code <= 57) {
      digits++;
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      alpha++;
    } else if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (code < 127) {
      punct++;
    } else {
      // Other non-ASCII scripts / emoji
      cjk++;
    }
  }

  const raw = cjk * 0.72 + alpha * 0.24 + digits * 0.85 + punct * 0.62 + newlines * 0.4;
  return raw > 0 ? Math.max(1, Math.ceil(raw)) : 0;
}

export function isMeaningfulContentString(s: string): boolean {
  const t = s.trim();
  if (t.length < 2) return false;
  if (URL_OR_DATA_RE.test(t)) return false;
  if (OPAQUE_ID_RE.test(t)) return false;
  if (CLASSIFIER_NOISE_RE.test(t)) return false;
  if (!/\s/.test(t) && BASE64_BLOB_RE.test(t)) return false;
  if (t.length <= 14 && /^[a-z0-9_./:-]+$/i.test(t) && !/[\u4e00-\u9fff]/.test(t)) return false;
  return true;
}

export function parseLengthPrefixedFrames(raw: string): unknown[] {
  const frames: unknown[] = [];
  const cleaned = raw.replace(/^\)\]\}'\s*/, '');
  const lines = cleaned.split('\n');
  for (const line of lines) {
    const t = line.trim();
    if (!t || (t[0] !== '[' && t[0] !== '{')) continue;
    try {
      frames.push(JSON.parse(t));
    } catch {}
  }
  return frames;
}

export function extractStringsFromJson(root: unknown, out: string[], maxNodes = 22000): void {
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < maxNodes) {
    const cur = stack.pop();
    visited++;
    if (typeof cur === 'string') {
      const trimmed = cur.trim();
      if (trimmed.length >= 2 && (trimmed[0] === '[' || trimmed[0] === '{')) {
        try {
          const nested = JSON.parse(trimmed);
          if (nested && typeof nested === 'object') {
            stack.push(nested);
            continue;
          }
        } catch {}
      }
      if (isMeaningfulContentString(trimmed)) {
        out.push(trimmed);
      }
    } else if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        if (cur[i] != null) stack.push(cur[i]);
      }
    } else if (cur && typeof cur === 'object') {
      const vals = Object.values(cur as Record<string, unknown>);
      for (let i = vals.length - 1; i >= 0; i--) {
        if (vals[i] != null) stack.push(vals[i]);
      }
    }
  }
}

function addDedupedStrings(target: Set<string>, candidates: string[]): void {
  for (const raw of candidates) {
    const t = raw.trim();
    if (!isMeaningfulContentString(t)) continue;
    // Skip exact duplicates and short substrings already covered by a longer string
    if (target.has(t)) continue;
    target.add(t);
  }
}

export interface HistoryTelemetryResult {
  tokens: number;
  turns: number;
  structured: boolean;
}

/**
 * Structured parser for Gemini `hNvQHb` conversation history RPC.
 * Extracts only actual user prompts, assistant responses, and thinking/tool step texts
 * per turn instead of blindly summing every JSON string in the envelope.
 * Falls back to generic JSON extraction for non-`hNvQHb` history responses.
 */
export function parseHistoryTelemetry(rawText: string): HistoryTelemetryResult | null {
  if (!rawText || rawText.length < 200) return null;
  const frames = parseLengthPrefixedFrames(rawText);
  if (frames.length === 0) return null;

  // Try structured `hNvQHb` parse first
  for (const frame of frames) {
    if (!Array.isArray(frame)) continue;
    for (const entry of frame) {
      if (!Array.isArray(entry) || entry[0] !== 'wrb.fr' || entry[1] !== 'hNvQHb') continue;
      if (typeof entry[2] !== 'string') continue;
      try {
        const payload = JSON.parse(entry[2]);
        const turnsArr = Array.isArray(payload) && Array.isArray(payload[0]) ? payload[0] : null;
        if (!turnsArr || turnsArr.length === 0) continue;

        let totalTokens = 0;
        let validTurns = 0;

        for (const turn of turnsArr) {
          if (!Array.isArray(turn)) continue;
          const turnStrings = new Set<string>();

          // 1. User prompt: turn[2][0] is string[]
          const userPromptParts =
            Array.isArray(turn[2]) && Array.isArray(turn[2][0]) ? turn[2][0] : [];
          for (const p of userPromptParts) {
            if (typeof p === 'string') addDedupedStrings(turnStrings, [p]);
          }

          // 2. Assistant response block: turn[3]
          const respBlock = Array.isArray(turn[3]) ? turn[3] : null;
          if (respBlock) {
            // 2a. Final text candidates: respBlock[0][0][1]
            const candList = Array.isArray(respBlock[0]) ? respBlock[0] : [];
            const firstCand = Array.isArray(candList[0]) ? candList[0] : null;
            if (firstCand && Array.isArray(firstCand[1])) {
              for (const chunk of firstCand[1]) {
                if (typeof chunk === 'string') addDedupedStrings(turnStrings, [chunk]);
              }
            }

            // 2b. Thinking & tool call steps (Task mode): respBlock[4]
            const stepsArr = Array.isArray(respBlock[4]) ? respBlock[4] : [];
            if (stepsArr.length > 0) {
              const stepStrs: string[] = [];
              extractStringsFromJson(stepsArr, stepStrs, 8000);
              addDedupedStrings(turnStrings, stepStrs);
            }
          }

          if (turnStrings.size > 0) {
            validTurns++;
            for (const s of turnStrings) {
              totalTokens += estimateGeminiTokens(s);
            }
          }
        }

        if (validTurns > 0 && totalTokens > 0) {
          return { tokens: totalTokens, turns: validTurns, structured: true };
        }
      } catch {}
    }
  }

  // Fallback: generic JSON string extraction
  if (rawText.length < 1200) return null;
  const strs: string[] = [];
  for (const f of frames) extractStringsFromJson(f, strs, 30000);
  if (strs.length === 0) return null;
  const uniq = new Set(strs);
  let tokens = 0;
  for (const s of uniq) tokens += estimateGeminiTokens(s);
  if (tokens < 20) return null;

  const turnIds = new Set<string>();
  const idRe = /"r_[A-Za-z0-9_-]{8,}"/g;
  let m: RegExpExecArray | null;
  while ((m = idRe.exec(rawText)) !== null) {
    turnIds.add(m[0]);
    if (turnIds.size > 500) break;
  }

  return { tokens, turns: turnIds.size, structured: false };
}

// ==================== Task Mode processSession Protobuf Decoder ====================

function decodeBase64ToBytes(b64: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
    return null;
  } catch {
    return null;
  }
}

const utf8Decoder =
  typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: true }) : null;

function tryDecodeUtf8(bytes: Uint8Array): string | null {
  if (bytes.length < 2) return null;
  try {
    const str = utf8Decoder
      ? utf8Decoder.decode(bytes)
      : typeof Buffer !== 'undefined'
        ? Buffer.from(bytes).toString('utf8')
        : null;
    if (!str) return null;
    // Reject binary blobs containing control chars other than \t \n \r
    let printable = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c === 9 || c === 10 || c === 13 || c >= 32) {
        printable++;
      } else {
        return null;
      }
    }
    return printable >= 2 ? str : null;
  } catch {
    return null;
  }
}

function walkProtobufStrings(
  buf: Uint8Array,
  out: string[],
  depth = 0,
  budget = { left: 1500 }
): void {
  if (depth > 8 || budget.left <= 0) return;
  let i = 0;
  const len = buf.length;

  while (i < len && budget.left > 0) {
    budget.left--;
    // Read tag varint
    let tag = 0;
    let shift = 0;
    let validTag = false;
    while (i < len && shift < 35) {
      const b = buf[i++];
      tag |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        validTag = true;
        break;
      }
      shift += 7;
    }
    if (!validTag || tag <= 0) return;

    const wireType = tag & 7;
    if (wireType === 0) {
      // varint
      while (i < len) {
        const b = buf[i++];
        if ((b & 0x80) === 0) break;
      }
    } else if (wireType === 1) {
      i += 8;
    } else if (wireType === 5) {
      i += 4;
    } else if (wireType === 2) {
      // length-delimited
      let subLen = 0;
      let lShift = 0;
      let validLen = false;
      while (i < len && lShift < 28) {
        const b = buf[i++];
        subLen |= (b & 0x7f) << lShift;
        if ((b & 0x80) === 0) {
          validLen = true;
          break;
        }
        lShift += 7;
      }
      if (!validLen || subLen < 0 || i + subLen > len) return;
      const sub = buf.subarray(i, i + subLen);
      i += subLen;

      // Try interpreting as plain UTF-8 text first; if not plain text, recurse as nested protobuf
      const decoded = tryDecodeUtf8(sub);
      if (decoded && isMeaningfulContentString(decoded)) {
        out.push(decoded.trim());
      } else if (subLen >= 4) {
        walkProtobufStrings(sub, out, depth + 1, budget);
      }
    } else {
      return;
    }
  }
}

/**
 * Extracts meaningful UTF-8 content strings from Gemini Task Mode `processSession`
 * WebChannel responses (e.g. `[[17, ["EuEdCAw..."]], [18, ["Ek8I..."]]]`).
 */
export function extractProcessSessionStrings(rawChunk: string): string[] {
  const frames = parseLengthPrefixedFrames(rawChunk);
  if (frames.length === 0) return [];
  const out: string[] = [];

  for (const frame of frames) {
    if (!Array.isArray(frame)) continue;
    for (const item of frame) {
      if (!Array.isArray(item) || !Array.isArray(item[1])) continue;
      for (const payload of item[1]) {
        if (typeof payload !== 'string' || payload.length < 8 || payload === 'noop') continue;
        const bytes = decodeBase64ToBytes(payload);
        if (!bytes || bytes.length < 4) continue;
        walkProtobufStrings(bytes, out);
      }
    }
  }
  return out;
}
