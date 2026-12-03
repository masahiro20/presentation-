# 01 地形のデータと計算

Status: done（2026-11-29）

- `SiteLevels.terrain`（`src/core/types.ts`）: 高さの点・段・設計 GL・道路の両端の高さ・隣地の段差・宅盤の幅・掘り込み車庫の屋根。高さはすべて同じ基準（前面道路の路面 = ±0）からの mm。
- `src/core/siteTerrain.ts`: Delaunay の三角形で補間、段の両側を別々に、法面は 1:1.5、雛形（道路側と奥・雛壇）、GL の候補、`syncLevelsFromTerrain`（今までの roadMm・neighborMm を作り直す → 資金計画の擁壁・日照の足元・説明の文がそのまま使える）。
- テスト: `tests/siteTerrain.test.ts`（架空の 16 × 24 m・奥へ 2.4 m 上がる敷地）。
