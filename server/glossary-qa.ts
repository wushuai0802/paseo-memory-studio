import type { StudioLocale } from "../shared/i18n.js";
import type { MemoryProjectRegistry } from "../shared/project-registry.js";
import type { BotsSnapshot } from "./bots-bridge.js";

export interface GlossaryFollowUp {
  q: string;
  a: string;
}

export interface GlossaryTopic {
  id: string;
  term: string;
  plainName: string;
  oneLiner: string;
  detail: string;
  realExample: string;
  keywords: string[];
  followUps: GlossaryFollowUp[];
}

export interface GuideAnswerResult {
  matchedTopicId: string;
  plainName: string;
  answer: string;
  example: string;
  followUps: GlossaryFollowUp[];
  suggestedBot: { id: string; name: string; title: string } | null;
}

export const GLOSSARY_TOPICS_EN: GlossaryTopic[] = [
  {
    id: "hub",
    term: "Mindmap Hub / Brain Dump",
    plainName: "Mindmap Hub · Quick Capture",
    oneLiner:
      "Write naturally without picking tags or folders first — Memory Studio classifies, checks for secrets, and routes your thought locally with zero LLM tokens.",
    detail:
      "Instead of forcing you to categorize every note upfront, the Mindmap Hub breaks down multi-step thoughts into actionable steps, strips/warns on credentials, detects matching project workspaces, and lets you save directly to memory, stage in Drafts, or dispatch to an optional bot.",
    realExample:
      "Example: 'Remember to add WAL checkpoints to api-server and never commit local .env secrets' splits into two steps and recommends tagging the api-server workspace.",
    keywords: ["hub", "mindmap", "brain dump", "capture", "quick", "how", "start"],
    followUps: [
      {
        q: "Does analyzing thoughts consume LLM tokens?",
        a: "No. Intent classification, project routing, secret detection, and glossary answers run 100% locally via deterministic rules with zero model token usage.",
      },
      {
        q: "When should I save to Drafts vs. Memory?",
        a: "Stage unverified ideas in Drafts while exploring, and save confirmed decisions, todos, or pitfalls directly into structured memory stores.",
      },
    ],
  },
  {
    id: "stores",
    term: "Stores & Canonical Slots",
    plainName: "Memory Stores & Canonical Slots",
    oneLiner:
      "Separate memories into clean stores (work, personal, global, default) and keep one authoritative slot per project baseline.",
    detail:
      "Built-in stores organize notes cleanly: 'work' for engineering workspaces, 'personal' for private notes/writing, 'global' for cross-project preferences and habits, and 'default' for general fallback notes. Authoritative records tagged with `slot:<scope>:master` stay updated rather than multiplying conflicting duplicates.",
    realExample:
      "When you mark a deployment spec as canonical in 'work', future sessions in that workspace receive it automatically at launch.",
    keywords: ["store", "stores", "slot", "bucket", "work", "personal", "global", "default"],
    followUps: [
      {
        q: "Can I add custom store names?",
        a: "Yes. Project rules in your local registry JSON can route workspaces to any lowercase store name such as 'ops', 'research', or 'mobile'.",
      },
    ],
  },
  {
    id: "guard",
    term: "Sensitive Breaker & Secret Fuse",
    plainName: "Privacy & Secret Fuse",
    oneLiner:
      "Automatically blocks memory reads/writes inside credential directories and prevents API keys or passwords from entering stored notes or logs.",
    detail:
      "Sensitive path rules check your workspace path before opening sessions or storing memories (covering .ssh, .aws, .gnupg, .codex, .claude, /secrets/, etc.). Content scans detect sk-, Bearer, github_pat_, private keys, and plaintext password literals before persistence.",
    realExample:
      "Opening an agent inside ~/.ssh or pasting an API key into Quick Capture triggers an instant block and offers one-click redaction.",
    keywords: ["secret", "privacy", "security", "breaker", "fuse", "token", "key", "password"],
    followUps: [
      {
        q: "Does the audit log record raw secrets?",
        a: "No. Every audit line passes through redactSecrets before touching audit.jsonl.",
      },
    ],
  },
  {
    id: "canonical",
    term: "Canonical / Decision Cards",
    plainName: "Canonical Baseline Cards",
    oneLiner:
      "High-priority truth cards representing settled architecture decisions, ports, and project invariants injected into every new session.",
    detail:
      "Canonical items are protected from automated cleanup pruning and ranked near the top of session injection right after open todos.",
    realExample:
      "Saving 'All API routes must remain strictly backward-compatible with v1 clients' as canonical ensures every future session respects it.",
    keywords: ["canonical", "decision", "baseline", "truth", "rule"],
    followUps: [
      {
        q: "Can old notes be promoted to canonical?",
        a: "Yes. In the Cleanup & Guard tab you can promote useful historical memories into canonical cards with one click.",
      },
    ],
  },
  {
    id: "mistake",
    term: "Mistake Notes",
    plainName: "Mistake Notes & Pitfalls",
    oneLiner:
      "Capture root causes and 'never do this again' rules so agents see them automatically before touching the same area.",
    detail:
      "Items tagged `mistake-note` are surfaced during session launch and highlighted in the Habits & Mistakes tab, and they are protected against accidental deletion.",
    realExample:
      "Recording 'Never run schema migrations without backing up production SQLite first' prevents agents from repeating the error.",
    keywords: ["mistake", "pitfall", "bug", "lesson", "error"],
    followUps: [],
  },
  {
    id: "pending",
    term: "Pending Notes",
    plainName: "Actionable Open Todos",
    oneLiner:
      "Lightweight pending todos tagged `pending-note` + `status:open` that are injected only while unfinished.",
    detail:
      "Once you mark a todo as Done in Memory Studio, its tag switches to `status:done`, keeping it in history while freeing up prompt budget in future sessions.",
    realExample:
      "Checking off 'Verify iOS compact layout' immediately removes it from next-session prompt injection.",
    keywords: ["pending", "todo", "task", "open", "done"],
    followUps: [],
  },
  {
    id: "context_guard",
    term: "Context Guard",
    plainName: "Zero-Token Context Guard",
    oneLiner:
      "Tracks live context window percentage, compaction events, and turn counts using Paseo snapshots with zero extra LLM calls.",
    detail:
      "When context usage crosses warning (default 45%) or critical (default 80%) thresholds, the Memory Pill and Chat Footer alert you so you can hand off cleanly before model quality degrades.",
    realExample:
      "Supports both 200k and 1M context window models and lets you snooze or mute alerts per session.",
    keywords: ["context", "guard", "threshold", "pill", "compaction", "tokens"],
    followUps: [],
  },
  {
    id: "handoff",
    term: "Two-Mode Relay Handoff",
    plainName: "Session Relay Handoff",
    oneLiner:
      "Roll over a crowded chat into a fresh sibling session via Mode A (Refined Summary) or Mode B (Zero-Token Fast Extract).",
    detail:
      "Handoff redacts secrets, saves the structured 6-section summary to memory and a local markdown archive, creates `Relay #N: ...` (even switching providers/models), adds bidirectional timeline cards, and locks the old session against accidental edits.",
    realExample:
      "Run `/handoff fast` in any session to switch from Claude to Codex immediately without spending another summary turn.",
    keywords: ["handoff", "relay", "mode a", "mode b", "fast", "refine", "switch"],
    followUps: [],
  },
  {
    id: "bots",
    term: "Optional Paseo Bots Integration",
    plainName: "Optional Paseo Bots Dispatch",
    oneLiner:
      "Disabled by default for privacy; when enabled, lets you dispatch triaged thoughts to your Paseo Bots roster without exposing any bot app credentials.",
    detail:
      "Memory Studio reads only safe display/routing metadata (name, title, provider, model, description) from `paseo-bots` and strips `apps`/secrets completely.",
    realExample:
      "Turn on 'Enable Paseo Bots Integration' in Settings if you run `paseo-bots` and want one-click dispatch from the Mindmap Hub.",
    keywords: ["bot", "bots", "paseo-bots", "dispatch", "team"],
    followUps: [],
  },
];

export const GLOSSARY_TOPICS_ZH: GlossaryTopic[] = [
  {
    id: "hub",
    term: "Mindmap Hub / Brain Dump",
    plainName: "随手记 · 思维捕手",
    oneLiner: "不用先选目录也不用管标签，自然写下来，系统在本地零 Token 自动拆条、排雷并推荐归档去向。",
    detail:
      "以前记一条想法得先想好放哪个库、打什么标签；现在直接输入大白话，系统会在本地免费拆解出子动作、做凭据排雷、匹配对应项目工作区，并支持存入记忆库、暂存草稿箱或（开启联动后）直接派给 Bot。",
    realExample:
      "例如输入「给 api-server 加上 WAL 检查点，千万别提交 .env 密钥」，系统会拆成两步并推荐归入对应的项目工作区。",
    keywords: ["随手", "捕手", "中枢", "思维导图", "怎么用", "入门"],
    followUps: [
      {
        q: "实时分析这句话的时候会消耗我的模型额度吗？",
        a: "完全不会。意图拆解、项目识别、隐私屏蔽和大白话科普全部由本地规则引擎运行，零大模型 Token 消耗。",
      },
      {
        q: "「暂存草稿」和「直接存记忆库」有什么区别？",
        a: "尚未核实的想法先放进本地待办草稿箱，确认成结论后再写入正式记忆库，避免把未验证猜测写脏基线。",
      },
    ],
  },
  {
    id: "stores",
    term: "Stores & Canonical Slots",
    plainName: "记忆分柜与「唯一最新总表」",
    oneLiner: "把记忆分成互不串味的抽屉（work / personal / global / default），每个项目核心总表通过 slot 保持唯一最新版。",
    detail:
      "内置分柜清晰隔离不同场景：work 放工程开发记忆、personal 放个人笔记或创作、global 放跨项目通用偏好、default 放未分类通用记录。带 `slot:<项目>:master` 标签的卡片在更新时可按版本替换，避免多份旧说明互相打架。",
    realExample:
      "将某个服务的架构定版写入 work 库后，下次在对应项目工作区新建对话会自动带出这张卡片。",
    keywords: ["slot", "store", "分柜", "抽屉", "work", "personal", "global"],
    followUps: [
      {
        q: "可以自定义其他分柜名称吗？",
        a: "可以。在本地项目注册表或「项目分柜」页新增项目时，可自由填写任意小写英文短横线分柜名（如 ops、research）。",
      },
    ],
  },
  {
    id: "guard",
    term: "Sensitive Breaker & Secret Fuse",
    plainName: "隐私保险丝（防误读密钥）",
    oneLiner: "遇到密码、API Key、Token 或敏感配置目录自动熔断拦截，绝不让私密凭据写入共享记忆或日志。",
    detail:
      "工作区路径命中 .ssh、.aws、.gnupg、.codex、.claude、/secrets/ 等高敏目录时会直接暂停自动读写；文本输入检测到 sk-、Bearer、github_pat_、私钥块或明文密码时立即拦截并支持一键脱敏。",
    realExample:
      "就算误粘贴了一段带 sk- 开头的 Key 到随手记，保存前也会立刻被拦截提醒脱敏。",
    keywords: ["安全", "隐私", "保险丝", "密钥", "token", "密码"],
    followUps: [
      {
        q: "本地审计日志会保存明文密码吗？",
        a: "不会。写入 audit.jsonl 前都会经过 redactSecrets 正则清洗。",
      },
    ],
  },
  {
    id: "canonical",
    term: "Canonical / Decision Cards",
    plainName: "定版说明书（长期铁律）",
    oneLiner: "代表“以后就照这个办”的高权重定版结论，新会话启动时优先注入，且受归档保护不被清理。",
    detail:
      "普通笔记积累多了会被稀释，定版卡片享受高优先级排序与清理白名单保护，确保关键技术选型和红线长期生效。",
    realExample:
      "把「所有对外接口必须保持向后兼容」标为定版卡片后，每个新开窗口都会自动读到这条规则。",
    keywords: ["canonical", "定版", "说明书", "基线", "decision"],
    followUps: [
      {
        q: "老记忆还能转成定版卡片吗？",
        a: "可以，在「老记忆梳理」标签页支持一键把高价值旧记忆晋升为定版卡片。",
      },
    ],
  },
  {
    id: "mistake",
    term: "Mistake Notes",
    plainName: "避坑笔记（错题本）",
    oneLiner: "把踩过的坑和禁止事项记入错题本，下次 AI 遇到同场景会自动看到并规避。",
    detail:
      "带 `mistake-note` 标签的记忆会在会话启动时自动注入，并在「习惯与错题」页集中管理，同时受到误删保护。",
    realExample:
      "记录「执行数据库迁移前必须先做备份快照」，可防止不同 Agent 重复踩同一个坑。",
    keywords: ["避坑", "错题", "教训", "mistake"],
    followUps: [],
  },
  {
    id: "pending",
    term: "Pending Notes",
    plainName: "动态待办（Pending Notes）",
    oneLiner: "带 `pending-note` 与 `status:open` 的轻量待办，未完成时自动提醒 AI，勾选完成后立刻释放上下文。",
    detail:
      "在「项目分柜」勾选完成待办后，状态自动切换为 `status:done`，历史记录完整保留但不再占用新会话的提示词配额。",
    realExample:
      "修复完某个界面对齐问题后点一下完成勾选，下次开对话就不会再重复提醒。",
    keywords: ["待办", "todo", "pending", "完成"],
    followUps: [],
  },
  {
    id: "context_guard",
    term: "Context Guard",
    plainName: "零额度上下文护栏",
    oneLiner: "零额外 Token 监控上下文占比、自动压缩次数与轮数，在模型变笨前及时预警。",
    detail:
      "默认在上下文达到 45% 温和提醒、80% 高亮预警（兼容 200k 与 1M 大窗口模型），支持在气泡中一键延后提醒或静音。",
    realExample:
      "当长对话接近 80% 占用时，聊天底部出现预警条，方便你一键交接到干净的新窗口。",
    keywords: ["护栏", "上下文", "预警", "压缩", "pill"],
    followUps: [],
  },
  {
    id: "handoff",
    term: "Two-Mode Relay Handoff",
    plainName: "双模式跨窗接力交接",
    oneLiner: "支持 Mode A（AI 精炼交接）与 Mode B（零额度快切提取），平滑开启新窗口继续干活。",
    detail:
      "交接时自动脱敏、将 6 段式摘要写入记忆库并落盘本地 Markdown 归档，支持跨 Provider/模型切换（如 Claude 切 Codex），在源/新窗口生成双向卡片并锁定源窗口防误改。",
    realExample:
      "在对话框直接输入 `/handoff fast` 即可不花额外模型额度提取时间线并开启 `接力#N` 新窗口。",
    keywords: ["交接", "接力", "handoff", "fast", "refine", "新窗"],
    followUps: [],
  },
  {
    id: "bots",
    term: "Optional Paseo Bots Integration",
    plainName: "可选 Paseo Bots 团队联动",
    oneLiner: "默认关闭以保障隐私；按需开启后，可将分诊后的想法一键派单给你的 Paseo Bots 角色，且绝不读取应用凭据。",
    detail:
      "开启集成后仅以只读方式读取 Bot 的展示名、职责、Provider 与模型配置，严格剔除 `apps` 及任何密钥字段。",
    realExample:
      "如果你同时使用 `paseo-bots` 插件，可在插件设置中开启联动开关，在思维导图中直接派单。",
    keywords: ["bot", "bots", "派单", "联动"],
    followUps: [],
  },
];

export function getGlossaryTopics(locale: StudioLocale = "en"): GlossaryTopic[] {
  return locale === "zh-CN" ? GLOSSARY_TOPICS_ZH : GLOSSARY_TOPICS_EN;
}

export function answerGuideQuestion(input: {
  question: string;
  topicId?: string;
  registry: MemoryProjectRegistry;
  botsSnapshot: BotsSnapshot;
  totalMemories?: number | null;
  locale?: StudioLocale;
}): GuideAnswerResult {
  const locale = input.locale ?? "en";
  const topics = getGlossaryTopics(locale);
  const q = input.question.trim();
  const qLow = q.toLowerCase();

  let matched: GlossaryTopic | undefined;
  if (input.topicId) {
    matched = topics.find((item) => item.id === input.topicId);
  }
  if (!matched && qLow) {
    matched = topics.find(
      (item) =>
        item.keywords.some((kw) => qLow.includes(kw.toLowerCase())) ||
        item.plainName.toLowerCase().includes(qLow) ||
        item.term.toLowerCase().includes(qLow),
    );
  }
  if (!matched) {
    matched = topics[0]!;
  }

  let answer = `${matched.oneLiner}\n\n${matched.detail}`;
  if (
    /(?:how many|count|total|status|多少|总数|几个|项目|库)/i.test(q) &&
    typeof input.totalMemories === "number"
  ) {
    answer =
      locale === "zh-CN"
        ? `当前共登记 ${input.registry.projects.length} 个项目工作区，记忆库共有 ${input.totalMemories.toLocaleString()} 条记录。\n\n${answer}`
        : `Currently tracking ${input.registry.projects.length} registered project workspace(s) and ${input.totalMemories.toLocaleString()} stored memory item(s).\n\n${answer}`;
  }

  const firstBot =
    input.botsSnapshot.enabled && input.botsSnapshot.available
      ? (input.botsSnapshot.leadId
          ? input.botsSnapshot.bots.find((b) => b.id === input.botsSnapshot.leadId)
          : null) ?? input.botsSnapshot.bots[0] ?? null
      : null;

  return {
    matchedTopicId: matched.id,
    plainName: matched.plainName,
    answer,
    example: matched.realExample,
    followUps: matched.followUps,
    suggestedBot: firstBot
      ? { id: firstBot.id, name: firstBot.name, title: firstBot.title }
      : null,
  };
}
