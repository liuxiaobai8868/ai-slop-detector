#!/usr/bin/env node
/**
 * 深层去AI化润色引擎 (Claude API 版)
 * 用法: node deai.js <input.md> [output.md]
 *
 * 读取小说文件，分段发送给 Claude API 进行深层去AI化改写，
 * 然后跑 anti-slop 扫描验证。
 */

const fs = require("fs")
const path = require("path")

// Claude API via a proxy (CLAUDE_API_BASE) or direct Anthropic
const API_KEY = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY
const API_BASE = process.env.CLAUDE_API_BASE || "https://api.anthropic.com"
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"
const PROXY_URL = process.env.HTTPS_PROXY || process.env.https_proxy || ""
const PROMPT_PATH = path.join(__dirname, "deai-prompt.md")

if (!API_KEY) {
  console.error("❌ 缺少 CLAUDE_API_KEY 或 ANTHROPIC_API_KEY 环境变量")
  console.error("   直连: export ANTHROPIC_API_KEY=sk-ant-...")
  console.error("   中转: export CLAUDE_API_KEY=your-key CLAUDE_API_BASE=https://proxy.example.com")
  process.exit(1)
}

const inputFile = process.argv[2]
if (!inputFile) {
  console.error("用法: node deai.js <input.md> [output.md]")
  process.exit(1)
}

const inputPath = path.resolve(inputFile)
if (!fs.existsSync(inputPath)) {
  console.error(`❌ 文件不存在: ${inputPath}`)
  process.exit(1)
}

const outputPath = process.argv[3]
  ? path.resolve(process.argv[3])
  : inputPath.replace(/\.md$/, "-deai.md")

const systemPrompt = fs.readFileSync(PROMPT_PATH, "utf-8")
const fullText = fs.readFileSync(inputPath, "utf-8")

// Split text into chunks of ~2000 Chinese chars
function splitIntoChunks(text, maxChars = 2000) {
  const lines = text.split("\n")
  const chunks = []
  let current = []
  let currentLen = 0

  for (const line of lines) {
    const cnChars = (line.match(/[\u4e00-\u9fff]/g) || []).length
    const lineLen = cnChars || line.length

    if (currentLen + lineLen > maxChars && current.length > 0) {
      chunks.push(current.join("\n"))
      current = []
      currentLen = 0
    }
    current.push(line)
    currentLen += lineLen
  }
  if (current.length > 0) {
    chunks.push(current.join("\n"))
  }
  return chunks
}

async function callClaude(text, chunkIndex, totalChunks) {
  const url = `${API_BASE.replace(/\/$/, "")}/v1/messages`

  const fetchOptions = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 8000,
      temperature: 0.9, // High temperature for diverse output
      system: systemPrompt,
      messages: [
        {
          role: "user",
          content: `请对以下小说文本进行深层去AI化改写（第${chunkIndex + 1}/${totalChunks}段）。

重要提醒：
- 禁词表中的词一个都不能出现（微微、缓缓、淡淡、静静、轻轻、不禁、竟然等）
- "像是"每段最多出现1次
- 改变句法结构，不是换同义词
- 加入口语化表达和语气词

原文：

${text}`,
        },
      ],
    }),
  }

  // Proxy support
  if (PROXY_URL) {
    try {
      const { ProxyAgent } = require("undici")
      fetchOptions.dispatcher = new ProxyAgent(PROXY_URL)
    } catch {
      process.env.https_proxy = PROXY_URL
    }
  }

  const res = await fetch(url, fetchOptions)

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Claude API error ${res.status}: ${err.substring(0, 200)}`)
  }

  const data = await res.json()
  return data.content?.[0]?.text || ""
}

// Post-processing: mechanical cleanup of any remaining forbidden words
function mechanicalCleanup(text) {
  const replacements = {
    "微微": ["略", "稍稍", "有点"],
    "缓缓": ["慢慢", "一点点地", "不紧不慢地"],
    "淡淡": ["浅浅", "随意", "不在意地"],
    "静静": ["安安静静", "没出声", "愣在那"],
    "轻轻": ["小心", "慢慢", "试探着"],
    "默默": ["没吭声", "闷头", "不说话地"],
    "悄悄地": ["偷偷", "趁人不注意", "不动声色地"],
    "不禁": ["忍不住", "没忍住", ""],
    "万万没想到": ["谁能想到", "鬼知道", ""],
    "众人皆惊": ["在场的人都愣了", "大家都没反应过来", ""],
    "就在这时": ["这当口", "话还没说完", ""],
    "突然间": ["冷不丁", "猛地", ""],
    "话音刚落": ["话没说完", "嘴上这么说着", ""],
    "正当此时": ["偏偏这时候", "赶巧", ""],
  }

  let result = text
  for (const [forbidden, alts] of Object.entries(replacements)) {
    let idx = 0
    while (result.includes(forbidden)) {
      const alt = alts[idx % alts.length] || ""
      result = result.replace(forbidden, alt)
      idx++
    }
  }
  return result
}

async function main() {
  const chunks = splitIntoChunks(fullText)
  console.log(`\n🔧 深层去AI化润色引擎 (Claude API)`)
  console.log(`   模型: ${MODEL}`)
  console.log(`   API: ${API_BASE}`)
  console.log(`   输入: ${inputPath}`)
  console.log(`   输出: ${outputPath}`)
  console.log(`   分段: ${chunks.length} 段\n`)

  const results = []

  for (let i = 0; i < chunks.length; i++) {
    process.stdout.write(`   [${i + 1}/${chunks.length}] 润色中...`)
    try {
      let result = await callClaude(chunks[i], i, chunks.length)
      result = mechanicalCleanup(result)
      results.push(result)
      console.log(` ✅`)
    } catch (err) {
      console.log(` ❌ ${err.message}`)
      // Fallback: keep original but still clean it
      results.push(mechanicalCleanup(chunks[i]))
    }
  }

  const output = results.join("\n\n")
  fs.writeFileSync(outputPath, output, "utf-8")

  // Count words
  const origCn = (fullText.match(/[\u4e00-\u9fff]/g) || []).length
  const newCn = (output.match(/[\u4e00-\u9fff]/g) || []).length
  const ratio = Math.round((newCn / origCn) * 100)

  console.log(`\n📊 结果统计`)
  console.log(`   原文字数: ${origCn}`)
  console.log(`   润色字数: ${newCn} (${ratio}%)`)
  console.log(`   输出文件: ${outputPath}`)

  // Auto-run anti-slop scan on output
  console.log(`\n🔍 自动扫描润色结果...\n`)
  const { execSync } = require("child_process")
  try {
    const scanResult = execSync(
      `node "${path.join(__dirname, "scan.js")}" "${outputPath}"`,
      { encoding: "utf-8" }
    )
    console.log(scanResult)
  } catch (e) {
    console.log(e.stdout || "扫描失败")
  }

  console.log(`✅ 完成！对比润色前后效果：`)
  console.log(`   原文: node anti-slop/scan.js "${inputFile}"`)
  console.log(`   润色: node anti-slop/scan.js "${outputPath}"`)
}

main().catch((err) => {
  console.error(`\n❌ 致命错误: ${err.message}`)
  process.exit(1)
})
