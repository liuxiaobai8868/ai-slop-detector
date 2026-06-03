#!/usr/bin/env node
/**
 * ANTI-SLOP 多语言扫描器
 * 用法: node scan.js <文件路径> [语言]
 * 语言: zh(默认) | en | es | ar | hi
 * 不指定语言时自动检测
 * 输出: 禁词统计 + 结构反模式检测 + 评分
 */

const fs = require("fs")
const path = require("path")

// === Language config ===
const LANG_FILES = {
  zh: "chinese-slop-list.json",
  en: "english-slop-list.json",
  es: "spanish-slop-list.json",
  ar: "arabic-slop-list.json",
  hi: "hindi-slop-list.json",
}

const LANG_LABELS = {
  zh: "ZH", en: "EN", es: "ES", ar: "AR", hi: "HI",
}

// === Language detection ===
function detectLanguage(text) {
  const sample = text.slice(0, 5000)
  let chinese = 0, arabic = 0, devanagari = 0, latin = 0, total = 0

  for (const ch of sample) {
    const code = ch.codePointAt(0)
    if (code <= 0x20) continue // whitespace/control
    total++
    if (code >= 0x4e00 && code <= 0x9fff) chinese++
    else if (code >= 0x0600 && code <= 0x06ff) arabic++
    else if (code >= 0x0900 && code <= 0x097f) devanagari++
    else if ((code >= 0x0041 && code <= 0x005a) || (code >= 0x0061 && code <= 0x007a) ||
             (code >= 0x00c0 && code <= 0x024f)) latin++
  }

  if (total === 0) return "zh"

  const zhRatio = chinese / total
  const arRatio = arabic / total
  const hiRatio = devanagari / total
  const latRatio = latin / total

  if (zhRatio > 0.3) return "zh"
  if (arRatio > 0.3) return "ar"
  if (hiRatio > 0.3) return "hi"
  if (latRatio > 0.3) {
    // Distinguish en vs es
    if (/[ñ¿¡]/.test(sample)) return "es"
    return "en"
  }
  return "zh" // fallback
}

// === Unified slop list adapter ===
// Extracts flat arrays of string patterns from varying JSON structures
function extractWords(wordsObj, lang) {
  // wordsObj can be:
  //   {category: [string, ...]}               — zh, en, es
  //   {category: [{ar/hi: string, ...}, ...]}  — ar tier1, hi tier1/tier2
  //   [{ar/hi: string, ...}, ...]              — ar tier2 (flat array, no categories)
  const result = []
  const langKey = lang // "ar" or "hi"

  if (Array.isArray(wordsObj)) {
    // flat array of objects or strings
    for (const item of wordsObj) {
      if (typeof item === "string") result.push(item)
      else if (item[langKey]) result.push(item[langKey])
      else if (item.ar) result.push(item.ar)
      else if (item.hi) result.push(item.hi)
    }
  } else if (typeof wordsObj === "object") {
    for (const category of Object.values(wordsObj)) {
      if (Array.isArray(category)) {
        for (const item of category) {
          if (typeof item === "string") result.push(item)
          else if (item[langKey]) result.push(item[langKey])
          else if (item.ar) result.push(item.ar)
          else if (item.hi) result.push(item.hi)
        }
      }
    }
  }
  return result
}

function extractPhrases(phrasesArr, lang) {
  // phrasesArr can be:
  //   [string, ...]                — zh, en, es
  //   [{ar/hi: string, ...}, ...]  — ar, hi
  if (!Array.isArray(phrasesArr)) return []
  const result = []
  for (const item of phrasesArr) {
    if (typeof item === "string") result.push(item)
    else if (item[lang]) result.push(item[lang])
    else if (item.ar) result.push(item.ar)
    else if (item.hi) result.push(item.hi)
  }
  return result
}

// Extract tier1 words with category info preserved
function extractTier1(wordsObj, lang) {
  // Returns [{word, category}, ...]
  const result = []
  if (Array.isArray(wordsObj)) {
    for (const item of wordsObj) {
      const w = typeof item === "string" ? item : (item[lang] || item.ar || item.hi || "")
      if (w) result.push({ word: w, category: "general" })
    }
  } else if (typeof wordsObj === "object") {
    for (const [category, arr] of Object.entries(wordsObj)) {
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const w = typeof item === "string" ? item : (item[lang] || item.ar || item.hi || "")
          if (w) result.push({ word: w, category })
        }
      }
    }
  }
  return result
}

// Extract tier2 words with category info preserved
function extractTier2(wordsObj, lang) {
  // Same logic as tier1 but may have flat array (ar)
  return extractTier1(wordsObj, lang)
}

// === Language-specific text processing ===
function splitSentences(text, lang) {
  if (lang === "zh") {
    return text
      .split(/[。！？]/)
      .map((s) => s.replace(/[\s\n"「」『』（）]/g, ""))
      .filter((s) => s.length > 2)
  }
  if (lang === "ar") {
    // Arabic uses ، . ؟ ! as sentence-enders
    return text
      .split(/[.!?؟。]/)
      .map((s) => s.replace(/[\n"""«»]/g, "").trim())
      .filter((s) => s.length > 2)
  }
  if (lang === "hi") {
    // Hindi uses | (purna viram) and ? !
    return text
      .split(/[।!?]/)
      .map((s) => s.replace(/[\n"""]/g, "").trim())
      .filter((s) => s.length > 2)
  }
  // en, es — split on .!? but not abbreviations like Mr. Dr.
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/[\n"""]/g, "").trim())
    .filter((s) => s.length > 2)
}

function extractDialogue(text, lang) {
  if (lang === "zh") {
    // Match dialogue per-line to avoid cross-paragraph matching with straight quotes
    const matches = []
    for (const line of text.split("\n")) {
      // Try 「」 first (clean pairs), then smart quotes "", then straight quotes ""
      const m = line.match(/「[^」「]{2,}」/g)
        || line.match(/\u201c[^\u201c\u201d]{2,}\u201d/g)
        || line.match(/"[^"\n]{2,}"/g)
      if (m) matches.push(...m)
    }
    return matches
  }
  if (lang === "ar") {
    // Arabic: «...» and "..."
    return text.match(/[«"][^»"]{2,}[»"]/g) || text.match(/["""][^"""]{2,}["""]/g) || []
  }
  if (lang === "hi") {
    return text.match(/["""][^"""]{2,}["""]/g) || []
  }
  // en, es: "..." and "..."
  return text.match(/["""][^"""]{2,}["""]/g) || []
}

function countTextUnits(text, lang) {
  // zh: character count; en/es: word count; ar/hi: word count
  if (lang === "zh") {
    const chars = text.match(/[\u4e00-\u9fff]/g)
    return chars ? chars.length : 0
  }
  // word count for all others
  const words = text.split(/\s+/).filter((w) => w.length > 0)
  return words.length
}

function getUnitLabel(lang) {
  return lang === "zh" ? "字" : "words"
}

function getDensityBase(lang) {
  // zh: per 1000 chars; others: per 1000 words
  return 1000
}

function getSentenceLength(sentence, lang) {
  if (lang === "zh") return sentence.length
  return sentence.split(/\s+/).filter((w) => w.length > 0).length
}

// === Main scan function ===
function scan(text, lang) {
  const SLOP = JSON.parse(
    fs.readFileSync(path.join(__dirname, LANG_FILES[lang]), "utf-8")
  )

  const results = {
    lang,
    tier1: [],
    tier2: [],
    tier3: [],
    structural: [],
    stats: {},
    score: 100,
  }

  // === Tier 1: Kill on sight ===
  const tier1Items = extractTier1(SLOP.tier1_kill.words, lang)
  for (const { word, category } of tier1Items) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const flags = lang === "en" || lang === "es" ? "gi" : "g"
    const regex = new RegExp(escaped, flags)
    const matches = text.match(regex)
    if (matches) {
      results.tier1.push({ word, count: matches.length, category })
      results.score -= matches.length * 3
    }
  }

  // === Tier 2: Suspect ===
  const paragraphs = text.split(/\n\n+/).filter((p) => p.trim())
  const tier2Items = extractTier2(SLOP.tier2_suspect.words, lang)
  for (const { word, category } of tier2Items) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const flags = lang === "en" || lang === "es" ? "gi" : "g"
    const regex = new RegExp(escaped, flags)
    const matches = text.match(regex)
    if (matches) {
      results.tier2.push({ word, count: matches.length, category })
      if (matches.length > paragraphs.length * 0.3) {
        results.score -= Math.floor(matches.length * 0.5)
      }
    }
  }

  // === Tier 3: Waste phrases ===
  const tier3Phrases = extractPhrases(SLOP.tier3_waste.phrases, lang)
  for (const phrase of tier3Phrases) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const flags = lang === "en" || lang === "es" ? "gi" : "g"
    const regex = new RegExp(escaped, flags)
    const matches = text.match(regex)
    if (matches) {
      results.tier3.push({ phrase, count: matches.length })
      results.score -= matches.length * 2
    }
  }

  // === Structural: Pattern detection ===
  const textUnitCount = countTextUnits(text, lang)
  const unitLabel = getUnitLabel(lang)
  const densityBase = getDensityBase(lang)

  if (lang === "zh") {
    // Chinese-specific structural patterns (original logic)
    _scanStructuralZH(text, paragraphs, results, textUnitCount)
  } else if (lang === "en") {
    _scanStructuralEN(text, paragraphs, results, textUnitCount)
  } else if (lang === "es") {
    _scanStructuralES(text, paragraphs, results, textUnitCount)
  } else if (lang === "ar") {
    _scanStructuralAR(text, paragraphs, results, textUnitCount)
  } else if (lang === "hi") {
    _scanStructuralHI(text, paragraphs, results, textUnitCount)
  }

  // === Sentence length stats (universal) ===
  const sentences = splitSentences(text, lang)
  if (sentences.length > 10) {
    const lens = sentences.map((s) => getSentenceLength(s, lang))
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length
    const stddev = Math.sqrt(
      lens.reduce((sum, l) => sum + (l - mean) ** 2, 0) / lens.length
    )
    results.stats.sentenceMeanLen = mean.toFixed(1)
    results.stats.sentenceLenStddev = stddev.toFixed(1)
    const stdThreshold = lang === "zh" ? 8 : 4
    if (stddev < stdThreshold) {
      results.structural.push({
        id: "STAT",
        name: lang === "zh" ? "句长变化不足" : "Sentence length too uniform",
        stddev: stddev.toFixed(1),
        threshold: String(stdThreshold),
      })
      results.score -= 5
    }
  }

  // === Paragraph uniformity (universal) ===
  const paraLengths = paragraphs.map((p) => {
    if (lang === "zh") return p.replace(/\s/g, "").length
    return p.split(/\s+/).filter((w) => w.length > 0).length
  }).filter((l) => l > (lang === "zh" ? 10 : 5))

  if (paraLengths.length > 5) {
    const mean = paraLengths.reduce((a, b) => a + b, 0) / paraLengths.length
    const stddev = Math.sqrt(
      paraLengths.reduce((sum, l) => sum + (l - mean) ** 2, 0) / paraLengths.length
    )
    const cv = stddev / mean
    results.stats.paragraphCV = cv.toFixed(3)
    if (cv < 0.3) {
      results.structural.push({
        id: "SP07",
        name: lang === "zh" ? "段落长度过于均匀" : "Paragraph length too uniform",
        cv: cv.toFixed(3),
        threshold: "0.3",
      })
      results.score -= 5
    }
  }

  // === Scene divider count (universal) ===
  const dividers = text.match(/^---$/gm)
  if (dividers && dividers.length > 4) {
    results.structural.push({
      id: "SP06",
      name: lang === "zh" ? "分割线过多" : "Too many scene dividers",
      count: dividers.length,
    })
    results.score -= dividers.length - 4
  }

  // === General stats ===
  results.stats.totalUnits = textUnitCount
  results.stats.unitLabel = unitLabel
  results.stats.paragraphCount = paragraphs.length
  results.stats.sentenceCount = sentences.length

  // Clamp score
  results.score = Math.max(0, Math.min(100, results.score))

  return results
}

// === Chinese structural patterns ===
function _scanStructuralZH(text, paragraphs, results, charCount) {
  // SP02: Triple listing
  const tripleList = text.match(/、[^。、]{2,8}、[^。、]{2,8}、/g)
  if (tripleList && tripleList.length > 3) {
    results.structural.push({
      id: "SP02", name: "三连列举", count: tripleList.length,
      samples: tripleList.slice(0, 3),
    })
    results.score -= tripleList.length
  }

  // SP03: Negation triple
  const negTriple = text.match(/不是.{2,10}[，,]不是.{2,10}[，,]是/g)
  if (negTriple && negTriple.length > 1) {
    results.structural.push({
      id: "SP03", name: "否定三连", count: negTriple.length,
      samples: negTriple.slice(0, 3),
    })
    results.score -= negTriple.length * 2
  }

  // SP05: Simile density
  const similes = text.match(/像是|仿佛|宛如|犹如|好似|好像/g)
  const similesPer1k = similes ? (similes.length / charCount) * 1000 : 0
  if (similesPer1k > 2) {
    results.structural.push({
      id: "SP05", name: "比喻过密",
      density: similesPer1k.toFixed(2) + "/千字", count: similes.length,
    })
    results.score -= Math.floor(similesPer1k)
  }
  results.stats.simileDensity = similesPer1k.toFixed(2) + "/千字"

  // SP01: Over-explanation
  const overExplain = text.match(/[。！？][""」]?\s*[他她](想|觉得|感到|意识到|明白|知道|发现|察觉)/g)
  const overExplainCount = overExplain ? overExplain.length : 0
  const overExplainPer1k = charCount > 0 ? (overExplainCount / charCount) * 1000 : 0
  if (overExplainPer1k > 3) {
    results.structural.push({
      id: "SP01", name: "过度解释", count: overExplainCount,
      density: overExplainPer1k.toFixed(2) + "/千字",
      samples: overExplain.slice(0, 3).map((s) => s.trim()),
    })
    results.score -= overExplainCount
  }

  // SP04: Thought listing
  const thoughtListPattern = /(?:[。！？\n]|^)\s*[^。！？]{0,5}(?:想到|想起|记得|回忆起)[^。]*[。！？]\s*[^。！？]{0,5}(?:想到|想起|记得|回忆起)/g
  const thoughtList = text.match(thoughtListPattern)
  if (thoughtList && thoughtList.length > 2) {
    results.structural.push({
      id: "SP04", name: "思考清单化", count: thoughtList.length,
      samples: thoughtList.slice(0, 3).map((s) => s.trim().substring(0, 50)),
    })
    results.score -= thoughtList.length * 2
  }

  // SP10: Dialogue symmetry
  const dialogueMatches = extractDialogue(text, "zh")
  const dialogueStarts = {}
  for (const d of dialogueMatches) {
    const inner = d.replace(/^[""「]|[""」]$/g, "")
    if (inner.length >= 3) {
      const prefix = inner.substring(0, 3)
      dialogueStarts[prefix] = (dialogueStarts[prefix] || 0) + 1
    }
  }
  const symmetricPrefixes = Object.entries(dialogueStarts).filter(([, c]) => c >= 3)
  if (symmetricPrefixes.length > 0) {
    const totalSymmetric = symmetricPrefixes.reduce((sum, [, c]) => sum + c, 0)
    results.structural.push({
      id: "SP10", name: "对话对称", count: totalSymmetric,
      samples: symmetricPrefixes.slice(0, 3).map(([p, c]) => `"${p}..." × ${c}`),
    })
    results.score -= symmetricPrefixes.length * 2
  }

  // SP11: Bookish dialogue
  const bookishWords = ["然而", "因此", "此外", "总之", "综上", "换言之", "实际上", "事实上", "客观来说", "从某种意义上"]
  const dialogueText = dialogueMatches.map((d) => d.replace(/^["""\u201c「]|["""\u201d」]$/g, "")).join("")
  const dialogueCharCount = dialogueText.replace(/\s/g, "").length
  let bookishCount = 0
  const bookishHits = []
  for (const bw of bookishWords) {
    const bwMatches = dialogueText.match(new RegExp(bw, "g"))
    if (bwMatches) {
      bookishCount += bwMatches.length
      bookishHits.push(`"${bw}" × ${bwMatches.length}`)
    }
  }
  const bookishPer1k = dialogueCharCount > 0 ? (bookishCount / dialogueCharCount) * 1000 : 0
  if (bookishPer1k > 2) {
    results.structural.push({
      id: "SP11", name: "对话书面化", count: bookishCount,
      density: bookishPer1k.toFixed(2) + "/千字对话",
      samples: bookishHits.slice(0, 5),
    })
    results.score -= bookishCount
  }

  // DIAL: Dialogue naturalness
  const modalParticles = dialogueText.match(/[吧啊呢嘛哦呗啥咋吗嗯哎]/g)
  const modalCount = modalParticles ? modalParticles.length : 0
  const incompleteSentences = dialogueText.match(/[…——]{1,}/g)
  const incompleteCount = incompleteSentences ? incompleteSentences.length : 0
  const modalPer1k = dialogueCharCount > 0 ? (modalCount / dialogueCharCount) * 1000 : 0
  results.stats.dialogueChars = dialogueCharCount
  results.stats.modalParticleDensity = modalPer1k.toFixed(2) + "/千字对话"
  if (dialogueCharCount > 500 && modalPer1k < 5) {
    results.structural.push({
      id: "DIAL", name: "对话自然度不足",
      density: modalPer1k.toFixed(2) + "/千字对话", threshold: "5/千字对话",
      detail: `语气词${modalCount}个, 不完整句${incompleteCount}个`,
    })
    results.score -= 3
  }

  // HOOK: Chapter-end hook
  const tailText = text.slice(-200)
  const hookSignals = {
    question: /？/.test(tailText),
    ellipsis: /[…]{1,}|\.{3,}/.test(tailText),
    infoGap: /不知道|到底|究竟|为什么|怎么会/.test(tailText),
    identity: /是谁|不是/.test(tailText),
  }
  const hookScore = Object.values(hookSignals).filter(Boolean).length
  results.stats.hookSignals = hookSignals
  if (hookScore === 0) {
    results.structural.push({
      id: "HOOK", name: "章末缺钩子",
      detail: "最后200字无问句、省略号、悬念词",
    })
    results.score -= 5
  }
}

// === English structural patterns ===
function _scanStructuralEN(text, paragraphs, results, wordCount) {
  // SP02: Triadic listing (X, Y, and Z)
  const tripleList = text.match(/\b\w+,\s+\w+,\s+and\s+\w+/gi)
  if (tripleList && tripleList.length > 3) {
    results.structural.push({
      id: "SP02", name: "Triadic listing", count: tripleList.length,
      samples: tripleList.slice(0, 3),
    })
    results.score -= tripleList.length
  }

  // SP03: Negation triple (not X, not Y, but Z)
  const negTriple = text.match(/not\s+\w+[^.]*,\s*not\s+\w+[^.]*,\s*but\s+/gi)
  if (negTriple && negTriple.length > 1) {
    results.structural.push({
      id: "SP03", name: "Negation triple", count: negTriple.length,
      samples: negTriple.slice(0, 3),
    })
    results.score -= negTriple.length * 2
  }

  // SP05: Simile density
  const similes = text.match(/\blike a\b|\bas if\b|\bas though\b|\bresembl/gi)
  const similesPer1k = similes ? (similes.length / wordCount) * 1000 : 0
  if (similesPer1k > 3) {
    results.structural.push({
      id: "SP05", name: "Simile overload",
      density: similesPer1k.toFixed(2) + "/1k words", count: similes.length,
    })
    results.score -= Math.floor(similesPer1k)
  }
  results.stats.simileDensity = similesPer1k.toFixed(2) + "/1k words"

  // SP01: Show-then-tell
  const overExplain = text.match(/[.!?][""]?\s*(He|She|They)\s+(thought|felt|realized|knew|sensed|understood|noticed)/gi)
  const overExplainCount = overExplain ? overExplain.length : 0
  const overExplainPer1k = wordCount > 0 ? (overExplainCount / wordCount) * 1000 : 0
  if (overExplainPer1k > 3) {
    results.structural.push({
      id: "SP01", name: "Show-then-tell", count: overExplainCount,
      density: overExplainPer1k.toFixed(2) + "/1k words",
      samples: overExplain.slice(0, 3).map((s) => s.trim()),
    })
    results.score -= overExplainCount
  }

  // SP10: Dialogue symmetry
  const dialogueMatches = extractDialogue(text, "en")
  const dialogueStarts = {}
  for (const d of dialogueMatches) {
    const inner = d.replace(/^["""]/g, "").replace(/["""]$/g, "")
    const firstWord = inner.split(/\s+/)[0]
    if (firstWord && firstWord.length >= 2) {
      dialogueStarts[firstWord] = (dialogueStarts[firstWord] || 0) + 1
    }
  }
  const symmetricPrefixes = Object.entries(dialogueStarts).filter(([, c]) => c >= 3)
  if (symmetricPrefixes.length > 0) {
    const totalSymmetric = symmetricPrefixes.reduce((sum, [, c]) => sum + c, 0)
    results.structural.push({
      id: "SP10", name: "Dialogue symmetry", count: totalSymmetric,
      samples: symmetricPrefixes.slice(0, 3).map(([p, c]) => `"${p}..." × ${c}`),
    })
    results.score -= symmetricPrefixes.length * 2
  }

  // SP11: Bookish dialogue
  const bookishWords = ["however", "furthermore", "moreover", "nevertheless", "consequently", "therefore", "additionally", "in conclusion", "fundamentally"]
  const dialogueText = dialogueMatches.map((d) => d.replace(/^["""]/g, "").replace(/["""]$/g, "")).join(" ")
  const dialogueWordCount = dialogueText.split(/\s+/).filter((w) => w.length > 0).length
  let bookishCount = 0
  const bookishHits = []
  for (const bw of bookishWords) {
    const bwMatches = dialogueText.match(new RegExp(`\\b${bw}\\b`, "gi"))
    if (bwMatches) {
      bookishCount += bwMatches.length
      bookishHits.push(`"${bw}" × ${bwMatches.length}`)
    }
  }
  const bookishPer1k = dialogueWordCount > 0 ? (bookishCount / dialogueWordCount) * 1000 : 0
  if (bookishPer1k > 5) {
    results.structural.push({
      id: "SP11", name: "Bookish dialogue", count: bookishCount,
      density: bookishPer1k.toFixed(2) + "/1k dialogue words",
      samples: bookishHits.slice(0, 5),
    })
    results.score -= bookishCount
  }

  // DIAL: Dialogue naturalness (contractions, fragments)
  const contractions = dialogueText.match(/\b\w+'(t|s|re|ve|ll|d|m)\b/gi)
  const contractionCount = contractions ? contractions.length : 0
  const contractionPer1k = dialogueWordCount > 0 ? (contractionCount / dialogueWordCount) * 1000 : 0
  results.stats.dialogueWords = dialogueWordCount
  results.stats.contractionDensity = contractionPer1k.toFixed(2) + "/1k dialogue words"
  if (dialogueWordCount > 200 && contractionPer1k < 10) {
    results.structural.push({
      id: "DIAL", name: "Dialogue too formal",
      density: contractionPer1k.toFixed(2) + "/1k dialogue words", threshold: "10/1k",
      detail: `Contractions: ${contractionCount}`,
    })
    results.score -= 3
  }

  // HOOK: Chapter-end hook
  _scanHookEN(text, results)
}

// === Spanish structural patterns ===
function _scanStructuralES(text, paragraphs, results, wordCount) {
  // SP05: Simile density
  const similes = text.match(/\bcomo si\b|\bcomo un\b|\bcomo una\b|\bparecía\b|\basemejaba\b/gi)
  const similesPer1k = similes ? (similes.length / wordCount) * 1000 : 0
  if (similesPer1k > 3) {
    results.structural.push({
      id: "SP05", name: "Exceso de comparaciones",
      density: similesPer1k.toFixed(2) + "/1k words", count: similes.length,
    })
    results.score -= Math.floor(similesPer1k)
  }
  results.stats.simileDensity = similesPer1k.toFixed(2) + "/1k words"

  // SP01: Show-then-tell
  const overExplain = text.match(/[.!?][""]?\s*(Él|Ella|Ellos)\s+(pensó|sintió|se dio cuenta|supo|notó|comprendió)/gi)
  const overExplainCount = overExplain ? overExplain.length : 0
  if (overExplainCount > 3) {
    results.structural.push({
      id: "SP01", name: "Mostrar-luego-explicar", count: overExplainCount,
      samples: overExplain.slice(0, 3).map((s) => s.trim()),
    })
    results.score -= overExplainCount
  }

  // SP10: Dialogue symmetry
  const dialogueMatches = extractDialogue(text, "es")
  const dialogueStarts = {}
  for (const d of dialogueMatches) {
    const inner = d.replace(/^["""]/g, "").replace(/["""]$/g, "")
    const firstWord = inner.split(/\s+/)[0]
    if (firstWord && firstWord.length >= 2) {
      dialogueStarts[firstWord] = (dialogueStarts[firstWord] || 0) + 1
    }
  }
  const symmetricPrefixes = Object.entries(dialogueStarts).filter(([, c]) => c >= 3)
  if (symmetricPrefixes.length > 0) {
    const totalSymmetric = symmetricPrefixes.reduce((sum, [, c]) => sum + c, 0)
    results.structural.push({
      id: "SP10", name: "Simetría de diálogo", count: totalSymmetric,
      samples: symmetricPrefixes.slice(0, 3).map(([p, c]) => `"${p}..." × ${c}`),
    })
    results.score -= symmetricPrefixes.length * 2
  }

  // HOOK: Chapter-end hook
  _scanHookEN(text, results) // same punctuation-based logic works for es
}

// === Arabic structural patterns ===
function _scanStructuralAR(text, paragraphs, results, wordCount) {
  // SP05: Simile density — Arabic uses كأن / مثل / كما لو
  const similes = text.match(/كأن|مثل|كما لو/g)
  const similesPer1k = similes ? (similes.length / wordCount) * 1000 : 0
  if (similesPer1k > 3) {
    results.structural.push({
      id: "SP05", name: "Simile overload",
      density: similesPer1k.toFixed(2) + "/1k words", count: similes.length,
    })
    results.score -= Math.floor(similesPer1k)
  }
  results.stats.simileDensity = similesPer1k.toFixed(2) + "/1k words"

  // SP10: Dialogue symmetry
  const dialogueMatches = extractDialogue(text, "ar")
  const dialogueStarts = {}
  for (const d of dialogueMatches) {
    const inner = d.replace(/^[«"""]/g, "").replace(/[»"""]$/g, "")
    const firstWord = inner.split(/\s+/)[0]
    if (firstWord && firstWord.length >= 2) {
      dialogueStarts[firstWord] = (dialogueStarts[firstWord] || 0) + 1
    }
  }
  const symmetricPrefixes = Object.entries(dialogueStarts).filter(([, c]) => c >= 3)
  if (symmetricPrefixes.length > 0) {
    const totalSymmetric = symmetricPrefixes.reduce((sum, [, c]) => sum + c, 0)
    results.structural.push({
      id: "SP10", name: "Dialogue symmetry", count: totalSymmetric,
      samples: symmetricPrefixes.slice(0, 3).map(([p, c]) => `"${p}..." × ${c}`),
    })
    results.score -= symmetricPrefixes.length * 2
  }

  // HOOK: Chapter-end hook (Arabic)
  const tailText = text.slice(-300)
  const hookSignals = {
    question: /؟/.test(tailText),
    ellipsis: /[…]{1,}|\.{3,}/.test(tailText),
    infoGap: /لماذا|كيف|من يكون|ما الذي/.test(tailText),
  }
  const hookScore = Object.values(hookSignals).filter(Boolean).length
  results.stats.hookSignals = hookSignals
  if (hookScore === 0) {
    results.structural.push({
      id: "HOOK", name: "No chapter-end hook",
      detail: "Last 300 chars: no question, ellipsis, or suspense marker",
    })
    results.score -= 5
  }
}

// === Hindi structural patterns ===
function _scanStructuralHI(text, paragraphs, results, wordCount) {
  // SP05: Simile density — Hindi uses जैसे / मानो / गोया
  const similes = text.match(/जैसे|मानो|गोया/g)
  const similesPer1k = similes ? (similes.length / wordCount) * 1000 : 0
  if (similesPer1k > 3) {
    results.structural.push({
      id: "SP05", name: "Simile overload",
      density: similesPer1k.toFixed(2) + "/1k words", count: similes.length,
    })
    results.score -= Math.floor(similesPer1k)
  }
  results.stats.simileDensity = similesPer1k.toFixed(2) + "/1k words"

  // SP01: Show-then-tell (Hindi)
  const overExplain = text.match(/[।!?]\s*(उसने|उसे|वह)\s*(सोचा|महसूस किया|समझ गय|जान गय|पता चला)/g)
  const overExplainCount = overExplain ? overExplain.length : 0
  if (overExplainCount > 3) {
    results.structural.push({
      id: "SP01", name: "Show-then-tell", count: overExplainCount,
      samples: overExplain.slice(0, 3).map((s) => s.trim()),
    })
    results.score -= overExplainCount
  }

  // SP10: Dialogue symmetry
  const dialogueMatches = extractDialogue(text, "hi")
  const dialogueStarts = {}
  for (const d of dialogueMatches) {
    const inner = d.replace(/^["""]/g, "").replace(/["""]$/g, "")
    const firstWord = inner.split(/\s+/)[0]
    if (firstWord && firstWord.length >= 2) {
      dialogueStarts[firstWord] = (dialogueStarts[firstWord] || 0) + 1
    }
  }
  const symmetricPrefixes = Object.entries(dialogueStarts).filter(([, c]) => c >= 3)
  if (symmetricPrefixes.length > 0) {
    const totalSymmetric = symmetricPrefixes.reduce((sum, [, c]) => sum + c, 0)
    results.structural.push({
      id: "SP10", name: "Dialogue symmetry", count: totalSymmetric,
      samples: symmetricPrefixes.slice(0, 3).map(([p, c]) => `"${p}..." × ${c}`),
    })
    results.score -= symmetricPrefixes.length * 2
  }

  // HOOK: Chapter-end hook (Hindi)
  const tailText = text.slice(-300)
  const hookSignals = {
    question: /\?|क्या|कौन|क्यों|कैसे/.test(tailText),
    ellipsis: /[…]{1,}|\.{3,}/.test(tailText),
    infoGap: /पता नहीं|आखिर|कौन था|क्या हुआ/.test(tailText),
  }
  const hookScore = Object.values(hookSignals).filter(Boolean).length
  results.stats.hookSignals = hookSignals
  if (hookScore === 0) {
    results.structural.push({
      id: "HOOK", name: "No chapter-end hook",
      detail: "Last 300 chars: no question, ellipsis, or suspense marker",
    })
    results.score -= 5
  }
}

// === English/Spanish hook detection ===
function _scanHookEN(text, results) {
  const tailText = text.slice(-500)
  const hookSignals = {
    question: /\?/.test(tailText),
    ellipsis: /[…]{1,}|\.{3,}/.test(tailText),
    infoGap: /didn't know|who was|what if|why would|how could|no sabía|quién era/i.test(tailText),
  }
  const hookScore = Object.values(hookSignals).filter(Boolean).length
  results.stats.hookSignals = hookSignals
  if (hookScore === 0) {
    results.structural.push({
      id: "HOOK", name: "No chapter-end hook",
      detail: "Last 500 chars: no question, ellipsis, or suspense marker",
    })
    results.score -= 5
  }
}

// === CLI ===
const filePath = process.argv[2]
const langArg = process.argv[3]

if (!filePath) {
  console.log("用法: node scan.js <文件路径> [语言]")
  console.log("语言: zh(默认) | en | es | ar | hi")
  console.log("不指定语言时自动检测")
  console.log("示例: node scan.js story.md en")
  console.log("示例: node scan.js ../zhihu/drafts/纸新娘.md")
  process.exit(1)
}

const text = fs.readFileSync(path.resolve(filePath), "utf-8")

let lang
if (langArg && LANG_FILES[langArg]) {
  lang = langArg
} else if (langArg) {
  console.error(`不支持的语言: ${langArg}，可选: ${Object.keys(LANG_FILES).join(", ")}`)
  process.exit(1)
} else {
  lang = detectLanguage(text)
}

const results = scan(text, lang)

// === Output ===
const label = LANG_LABELS[lang]
const isZH = lang === "zh"
const u = results.stats.unitLabel

console.log(`\n=== ANTI-SLOP 扫描报告 [${label}] ===\n`)

console.log(`📊 ${isZH ? "基础统计" : "Stats"}`)
console.log(`   ${isZH ? "字数" : "Word count"}: ${results.stats.totalUnits}`)
console.log(`   ${isZH ? "段落" : "Paragraphs"}: ${results.stats.paragraphCount}`)
console.log(`   ${isZH ? "句子" : "Sentences"}: ${results.stats.sentenceCount}`)
console.log(`   ${isZH ? "平均句长" : "Avg sentence"}: ${results.stats.sentenceMeanLen || "N/A"}${isZH ? "字" : " " + u}`)
console.log(`   ${isZH ? "句长标准差" : "Sentence σ"}: ${results.stats.sentenceLenStddev || "N/A"}`)
console.log(`   ${isZH ? "段落变化系数" : "Paragraph CV"}: ${results.stats.paragraphCV || "N/A"}`)
console.log(`   ${isZH ? "比喻密度" : "Simile density"}: ${results.stats.simileDensity || "N/A"}`)
if (isZH) {
  console.log(`   对话字数: ${results.stats.dialogueChars || 0}`)
  console.log(`   语气词密度: ${results.stats.modalParticleDensity || "N/A"}`)
} else if (lang === "en") {
  console.log(`   Dialogue words: ${results.stats.dialogueWords || 0}`)
  console.log(`   Contraction density: ${results.stats.contractionDensity || "N/A"}`)
}

console.log(`\n🔴 Tier 1 ${isZH ? "禁词 (见即杀)" : "Kill words"}: ${results.tier1.length}${isZH ? "种" : " types"}`)
for (const item of results.tier1.sort((a, b) => b.count - a.count)) {
  console.log(`   ❌ "${item.word}" × ${item.count} [${item.category}]`)
}

console.log(`\n🟡 Tier 2 ${isZH ? "可疑词" : "Suspect words"}: ${results.tier2.length}${isZH ? "种" : " types"}`)
for (const item of results.tier2.sort((a, b) => b.count - a.count).slice(0, 10)) {
  console.log(`   ⚠️  "${item.word}" × ${item.count} [${item.category}]`)
}

console.log(`\n⚪ Tier 3 ${isZH ? "废话短语" : "Waste phrases"}: ${results.tier3.length}${isZH ? "种" : " types"}`)
for (const item of results.tier3) {
  console.log(`   🗑️  "${item.phrase}" × ${item.count}`)
}

console.log(`\n🏗️  ${isZH ? "结构反模式" : "Structural antipatterns"}: ${results.structural.length}${isZH ? "项" : ""}`)
for (const item of results.structural) {
  console.log(`   📐 [${item.id}] ${item.name}${item.count ? ` × ${item.count}` : ""}${item.density ? ` (${item.density})` : ""}${item.cv ? ` (CV=${item.cv})` : ""}${item.stddev ? ` (σ=${item.stddev})` : ""}${item.detail ? ` — ${item.detail}` : ""}`)
  if (item.samples) {
    for (const s of item.samples) {
      console.log(`      "${String(s).substring(0, 60)}..."`)
    }
  }
}

// === Quality Radar ===
function clamp(v) { return Math.max(0, Math.min(100, Math.round(v))) }

const tier1Total = results.tier1.reduce((s, i) => s + i.count, 0)
const tier2Over = results.tier2.filter((i) => i.count > results.stats.paragraphCount * 0.3)
const tier2Penalty = tier2Over.reduce((s, i) => s + Math.floor(i.count * 0.5), 0)
const tier3Total = results.tier3.reduce((s, i) => s + i.count, 0)
const radarBanned = clamp(100 - (tier1Total * 3 + tier2Penalty + tier3Total * 2))

const structIds = new Set(results.structural.map((s) => s.id))
let structPenalty = 0
for (const s of results.structural) {
  if (["SP01", "SP02", "SP03", "SP04", "SP05", "SP06", "SP07"].includes(s.id)) {
    if (s.id === "SP02") structPenalty += s.count || 0
    else if (s.id === "SP03") structPenalty += (s.count || 0) * 2
    else if (s.id === "SP04") structPenalty += (s.count || 0) * 2
    else if (s.id === "SP05") structPenalty += Math.floor(parseFloat(s.density) || 0)
    else if (s.id === "SP06") structPenalty += (s.count || 0) - 4
    else if (s.id === "SP07") structPenalty += 5
    else if (s.id === "SP01") structPenalty += s.count || 0
  }
}
const radarStructure = clamp(100 - structPenalty)

const paraCV = results.stats.paragraphCV ? parseFloat(results.stats.paragraphCV) : 0
const sentStd = results.stats.sentenceLenStddev ? parseFloat(results.stats.sentenceLenStddev) : 0
const stdThresholdForRhythm = isZH ? 10 : 5
const stdMedThreshold = isZH ? 8 : 4
const stdLowThreshold = isZH ? 6 : 3
const stdMinThreshold = isZH ? 5 : 2.5
let radarRhythm = 40
if (paraCV > 0.4 && sentStd > stdThresholdForRhythm) radarRhythm = 100
else if (paraCV > 0.3 && sentStd > stdMedThreshold) radarRhythm = 80
else if (paraCV > 0.25 && sentStd > stdLowThreshold) radarRhythm = 60
else if (paraCV > 0.2 || sentStd > stdMinThreshold) radarRhythm = 50

let dialoguePenalty = 0
if (structIds.has("DIAL")) dialoguePenalty += 3
if (structIds.has("SP10")) dialoguePenalty += results.structural.find((s) => s.id === "SP10")?.count ? 2 : 0
if (structIds.has("SP11")) dialoguePenalty += results.structural.find((s) => s.id === "SP11")?.count || 0
const radarDialogue = clamp(100 - dialoguePenalty * 5)

const hookSigs = results.stats.hookSignals || {}
const hookCount = Object.values(hookSigs).filter(Boolean).length
const radarHook = hookCount >= 3 ? 100 : hookCount === 2 ? 80 : hookCount === 1 ? 60 : 30

const radarTotal = clamp(Math.round(
  radarBanned * 0.25 + radarStructure * 0.2 + radarRhythm * 0.2 +
  radarDialogue * 0.2 + radarHook * 0.15
))

console.log(`\n📊 ${isZH ? "质量雷达" : "Quality Radar"}`)
console.log(`   ${isZH ? "禁词" : "Banned"}: ${radarBanned}/100`)
console.log(`   ${isZH ? "结构" : "Structure"}: ${radarStructure}/100`)
console.log(`   ${isZH ? "节奏" : "Rhythm"}: ${radarRhythm}/100`)
console.log(`   ${isZH ? "对话" : "Dialogue"}: ${radarDialogue}/100`)
console.log(`   ${isZH ? "钩子" : "Hook"}: ${radarHook}/100`)
console.log(`   ${isZH ? "综合" : "Overall"}: ${radarTotal}/100`)

console.log(`\n${"=".repeat(40)}`)
console.log(`   ANTI-SLOP ${isZH ? "评分" : "Score"}: ${results.score}/100`)
console.log(`   ${results.score >= 90 ? "✅ " + (isZH ? "达标" : "Pass") : results.score >= 75 ? "⚠️ " + (isZH ? "需润色" : "Needs polish") : "❌ " + (isZH ? "需重写" : "Needs rewrite")}`)
console.log(`${"=".repeat(40)}\n`)

// Export for use as module
module.exports = { scan, detectLanguage }
