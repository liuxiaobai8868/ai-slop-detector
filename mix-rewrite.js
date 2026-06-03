#!/usr/bin/env node
/**
 * 混改引擎：从多篇素材文章中提取风格和元素，生成全新文章
 * 用法: node mix-rewrite.js <素材目录或文件列表> <输出文件>
 */

const fs = require("fs")
const path = require("path")

const API_KEY = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY
const API_BASE = process.env.CLAUDE_API_BASE || "https://api.anthropic.com"
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"
const PROXY_URL = process.env.HTTPS_PROXY || process.env.https_proxy || ""
const DEAI_PROMPT = fs.readFileSync(path.join(__dirname, "deai-prompt.md"), "utf-8")

if (!API_KEY) {
  console.error("❌ 缺少 CLAUDE_API_KEY")
  process.exit(1)
}

async function callClaude(systemPrompt, userPrompt, maxTokens = 16000) {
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
      max_tokens: maxTokens,
      temperature: 0.95,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  }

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
    throw new Error(`Claude API error ${res.status}: ${err.substring(0, 300)}`)
  }

  const data = await res.json()
  return data.content?.[0]?.text || ""
}

async function main() {
  const outputFile = process.argv[process.argv.length - 1]
  const inputFiles = process.argv.slice(2, -1)

  if (inputFiles.length < 2 || !outputFile.endsWith(".md")) {
    console.error("用法: node mix-rewrite.js <素材1.md> <素材2.md> ... <输出.md>")
    process.exit(1)
  }

  // Read all source materials
  const materials = []
  for (const f of inputFiles) {
    const fp = path.resolve(f)
    if (!fs.existsSync(fp)) {
      console.error(`❌ 文件不存在: ${fp}`)
      continue
    }
    const content = fs.readFileSync(fp, "utf-8")
    const cnChars = (content.match(/[\u4e00-\u9fff]/g) || []).length
    materials.push({ file: path.basename(f), content, chars: cnChars })
    console.log(`   📄 ${path.basename(f)} (${cnChars}字)`)
  }

  if (materials.length < 2) {
    console.error("❌ 至少需要2篇素材文章")
    process.exit(1)
  }

  console.log(`\n🔧 混改引擎 (Claude API)`)
  console.log(`   素材: ${materials.length} 篇`)
  console.log(`   模型: ${MODEL}`)
  console.log(`   输出: ${outputFile}\n`)

  // Step 1: Extract writing patterns from each source
  console.log("   [1/3] 提取写作风格...")
  const extractPrompt = materials.map((m, i) =>
    `=== 素材${i + 1}: ${m.file} ===\n${m.content.substring(0, 3000)}\n`
  ).join("\n")

  const styleAnalysis = await callClaude(
    "你是一个文学分析专家。分析给定素材的写作风格特征。",
    `分析以下${materials.length}篇民间故事/悬疑短文的写作风格特征。提取：

1. 句式特征（句长分布、常用句型、断句习惯）
2. 叙述节奏（快慢交替、段落长短、转折方式）
3. 口语化程度（语气词使用、对话风格、方言元素）
4. 情节手法（悬念设置、反转技巧、氛围营造）
5. 独特的"人味"表达（非标准用法、个人化表达、信息量为零的自然句）

重点标注那些明显是"人写的"而非AI写的特征。

${extractPrompt}`,
    4000
  )

  // Step 2: Generate new story incorporating these patterns
  console.log("   [2/3] 混改生成新文章...")

  const allMaterialText = materials.map((m, i) =>
    `=== 素材${i + 1}: ${m.file} (${m.chars}字) ===\n${m.content}\n`
  ).join("\n")

  const newStory = await callClaude(
    `你是一个顶级短文作家。你的任务是从多篇素材中汲取灵感，写出一篇全新的民俗悬疑短文。

## 核心要求
- 写一篇全新的故事，不是拼接素材
- 从素材中学习：句式节奏、对话风格、叙述腔调、氛围营造手法
- 用第一人称"我"叙述
- 目标字数：8000-12000字
- 必须有付费卡点标记【===付费卡点===】，放在60%左右的位置
- 题材：民俗悬疑（纸扎相关）

## 去AI化规则（极其重要！）
${DEAI_PROMPT}

## 从素材中提取的风格分析
${styleAnalysis}`,

    `请基于以下素材的风格和灵感，创作一篇全新的民俗悬疑短文。

要求：
1. 故事是全新的，角色、情节、设定都是原创的
2. 但写作风格要模仿素材中的"人味"——句式不规则、口语化、有方言感
3. 第一人称叙述，代入感强
4. 前300字必须出现异常/悬念
5. 有至少2个反转
6. 在60%处设置付费卡点【===付费卡点===】
7. 严格遵守去AI化规则，禁词一个都不能用！

素材如下（学习风格，不要抄袭内容）：

${allMaterialText}

开始创作：`,
    16000
  )

  // Step 3: Post-process
  console.log("   [3/3] 后处理...")

  // Mechanical cleanup of any remaining forbidden words
  const replacements = {
    "微微": ["略", "稍稍", "有点"],
    "缓缓": ["慢慢", "一点点地", "不紧不慢地"],
    "淡淡": ["浅浅", "随意", "不在意地"],
    "静静": ["没出声", "愣在那", "一动不动"],
    "轻轻": ["小心", "慢慢", "试探着"],
    "默默": ["没吭声", "闷头", "不说话"],
    "不禁": ["忍不住", "没忍住", ""],
    "就在这时": ["这当口", "偏偏这时候", ""],
    "突然间": ["冷不丁", "猛地", ""],
    "万万没想到": ["谁能想到", "鬼知道", ""],
  }

  let result = newStory
  for (const [forbidden, alts] of Object.entries(replacements)) {
    let idx = 0
    while (result.includes(forbidden)) {
      const alt = alts[idx % alts.length] || ""
      result = result.replace(forbidden, alt)
      idx++
    }
  }

  const outputPath = path.resolve(outputFile)
  fs.writeFileSync(outputPath, result, "utf-8")

  const cnChars = (result.match(/[\u4e00-\u9fff]/g) || []).length
  console.log(`\n📊 结果`)
  console.log(`   字数: ${cnChars}`)
  console.log(`   输出: ${outputPath}`)

  // Auto-scan
  console.log(`\n🔍 扫描中...\n`)
  const { execSync } = require("child_process")
  try {
    console.log(execSync(
      `node "${path.join(__dirname, "scan.js")}" "${outputPath}"`,
      { encoding: "utf-8" }
    ))
  } catch (e) {
    console.log(e.stdout || "扫描失败")
  }
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`)
  process.exit(1)
})
