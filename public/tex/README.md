# 実写テクスチャ（写真品質の素材）

いずれも [Poly Haven](https://polyhaven.com/) の CC0（パブリックドメイン）素材です（1k、diff / nor_gl / rough）。
テイストの色に合わせて平均色を調整して使います（src/styles/photoTextures.ts）。

- poly_wool_herringbone / rough_linen: 家具の布（ソファ・ラグ・寝具・カーテン。写真品質と Blender 連携で使用）
- oak_veneer_01: 家具・造作・階段の踏板・戸の木（オークの突板。木目は部材の長さの向きに貼る。戸・板張りの壁は縦）
- laminate_floor_02: 木の床（板 8 枚の写真から 1 枚ずつ切り出して、板幅・長さの実寸で並べる。スイッチ heroMats）

## 縮めた形式（*.ktx2・chip.webp。スイッチ lightPhotos）

同じ写真を、GPU にそのまま置ける形（KTX2・ETC1S）に縮めたものです。中身は上の写真と同じで、描き足しはしていません。
元の JPEG は、書き出し（AR・glTF・光の計算）と、縮めた形式を使えない端末のために残しています。写真を差し替えたら `scripts/tex/encodeKtx2.mjs` で作り直します。

| 使った物 | 版 | 利用条件 | 使い所 |
|---|---|---|---|
| [ktx2-encoder](https://www.npmjs.com/package/ktx2-encoder) | 0.6.0 | MIT | 作るときだけ（公開物に入れない・package.json にも入れていない） |
| [Basis Universal](https://github.com/BinomialLLC/basis_universal)（変換の部品） | three.js 0.186 に同梱 | Apache License 2.0 | 開くとき（`basis_transcoder.js`・`.wasm`、合わせて約 580KB。写真を読むときだけ取得） |
