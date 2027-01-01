# 間取りプレゼン（ホームランディック向け）

共通の約束は `docs/global-CLAUDE.md`（誰目線で作るか・進め方・お客様の情報）。このリポジトリではそれに加えて以下を守る。

@docs/global-CLAUDE.md

## このツールの目線
- 使う人: 設計士・コーディネーター・営業（業務効率: PDF の図面を読み込むだけで 3D・図面・日照・見積・資料まで）
- 見る人: お客様（提案資料・体験リンク・仕様決定書を見て、ワクワクし、安心して決められること）
- 出てくるもの（資料・共有リンク・書類）は、必ずお客様の目線でも画面を見て確かめる。

## 決まっていること
- 入力は今後も PDF のプラン図面が基本。DXF・3DS（ARCHITREND ZERO の書き出し）は精度を上げる補助。
- 動画はツールでは作らない（外部の動画 AI で仕上げて取り込む）。パースの写真仕上げは 2 通り: 「決めの1枚」（2027-01 局長のご依頼で追加。この PC の Blender で、形・素材・日時を 3D と同じまま描く。AI は部材や景色を足さない）と、外部の Nano Banana Pro（これまでどおり取り込む）。
- コーディネーターの業務効率化（ショールーム予約など）は別ツールの領分。アイデアは `docs/IDEAS.md` に置いておく。

## 提出前の自己点検（毎回）
- お客様の図面 10 件以上を読み込み、外観まで立ち上げて、住宅・建築としておかしい所とバグを点検してから出す（`scripts/audit/shoot.mjs`）。
- 動作エラーの自動チェック `node scripts/audit/sweep.mjs <pdf> <outDir>`（各ステップのボタン・セレクト、方眼の道具ひとつずつ、3D の「窓・戸」の道具の各モードを触ってページのエラーを拾う）を 1〜2 件の図面で回し、issues 0 にしてから出す。
- `npx tsc --noEmit`・`npx vitest run --exclude 'tests/tmp/**'`・`npm run build` が通ること。
- 節目ごとに `PROGRESS.md` を更新し、コミットしたら必ずプッシュ（本番は Vercel が自動で更新）。
- コミットメッセージにモデル名を書かない。

## Agent skills

外から取り込んだスキルが `.claude/skills/` にある（一覧・呼び方・出どころは `.claude/skills/README.md`）。使うときの、このリポジトリでの決まり:

- スキルの文面は英語だが、やり取りと成果物は日本語。進め方・コミットとプッシュ・提出前の自己点検は、この CLAUDE.md が優先。
- スキルが「一時フォルダに書いて開く」と言う成果物（設計の見直しレポートなど）は、作業用の場所に書いて、見える形で渡す。
- スキルの中の `superpowers:test-driven-development` は `tdd`、`superpowers:verification-before-completion` は上の「提出前の自己点検」と読み替える。
- 見た目を作るとき（`frontend-design`）も、御社のテイスト（`docs/HOMELANDICK_STYLE.md`）と今の画面・資料の作りが基準。

### Issue tracker

仕様書・チケットは GitHub の Issue ではなく、リポジトリの中の Markdown（`docs/specs/<機能>/`）に置く。See `docs/agents/issue-tracker.md`.

### Domain docs

single-context（用語集 `GLOSSARY.md`、決定の記録 `docs/adr/`。どちらも必要になったときに作る）。See `docs/agents/domain.md`.
