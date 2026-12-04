# One More Lawn 音频资源解包说明

- 游戏：**One More Lawn**（Steam appid `5378110`，Electron 版 `1.0.6`）
- 安装目录：`D:\SteamLibrary\steamapps\common\One More Lawn`
- 解包日期：2026-12-05
- 解包工具：本仓库 `omlpak` v1.0.0（`node src/cli.js`）
- 运行环境：Windows，Node.js `v24.12.0`
- 校验工具：FFmpeg / ffprobe `8.0-full_build`（Gyan 构建）
- 输出目录：`extracted/audio/`（已被 [.gitignore](../.gitignore) 忽略，避免把游戏资源提交进仓库）

## 1. 资源格式识别

游戏资源位于 `resources/game.pak`，是自定义容器 **OMLP v1**。头部明文，索引和每个文件都使用
AES-256-CTR 加密，共用一把 32 字节密钥、各自独立的 16 字节 IV：

| 偏移 | 类型 | 内容 |
|---:|---|---|
| 0 | `char[4]` | magic `"OMLP"` |
| 4 | `u32 LE` | 版本（`1`） |
| 8 | `u32 LE` | 索引字节数 |
| 12 | `byte[16]` | 索引 IV |
| 28 | `byte[indexSize]` | 索引密文 → 解密后为 UTF-8 JSON |
| 28 + indexSize | — | 数据区 |

索引格式为 `{ "路径": [数据区偏移, 字节数, "文件 IV"], ... }`。本仓库的
[keys.json](../keys.json) 中的 1.0.6 密钥可直接解出索引，`omlpak` 会自动试解并校验。

实际检查结果：

| 文件 | 结果 |
|---|---|
| `resources/game.pak` | OMLP v1，308.2 MB，955 个条目，密钥验证通过 |
| `resources/skin.pak` | 21,153 字节，magic 不是 `OMLP`（皮肤数据），不含音频 |
| `resources/app.asar` | 原始字节扫描无 `.mp3/.wav/.ogg/...` 引用，不含游戏音频 |
| `resources.pak` / `chrome_*.pak` / `locales/*.pak` | Chromium 资源包，与游戏音频无关 |

`game.pak` 内共 **371 个音频文件**：

- `assets/radio/*.mp3`：40 首电台歌曲
- `assets/sfx/*.wav`：331 个音效
- `assets/demo/*.mp4`：2 个演示视频（仅 H.264 视频流，**不含音轨**）
- `assets/radio/canciones.json`、`pulsos.json`：电台曲目与节奏元数据

## 2. 提取方法

使用仓库自带 CLI 按分类过滤提取，`--flat` 保持原始文件名（源目录本身已按 `radio` / `sfx` 分类）：

```bash
GAME="D:\SteamLibrary\steamapps\common\One More Lawn\resources\game.pak"

# 40 首电台音乐
node src/cli.js extract "$GAME" extracted/audio/music/radio \
  --filter "assets/radio/.*\.mp3$" --flat

# 331 个音效
node src/cli.js extract "$GAME" extracted/audio/sfx \
  --filter "assets/sfx/.*\.wav$" --flat

# 曲目/节奏元数据（用于交叉校验）
node src/cli.js extract "$GAME" extracted/audio/metadata \
  --filter "^assets/radio/.*\.json$" --flat

# 2 个演示视频
node src/cli.js extract "$GAME" extracted/audio/demo-video \
  --filter "^assets/demo/.*\.mp4$" --flat
```

密钥解析顺序为 `--key` → 环境变量 `OMLPAK_KEY` → `keys.json` 自动试解，本次使用
`keys.json` 中已验证的 1.0.6 密钥。

## 3. 输出结构与分类

```
extracted/audio/
├── music/radio/      40 个 .mp3   电台歌曲（原 assets/radio）
├── sfx/             331 个 .wav   游戏音效（原 assets/sfx）
├── metadata/          2 个 .json   canciones.json、pulsos.json
├── demo-video/        2 个 .mp4   演示视频（无音轨）
├── manifest.json    完整清单：源路径、大小、SHA-256、编码、采样率、声道、时长
└── manifest.csv     同一份清单的表格版
```

原始文件名全部保留（如 `wrong-pill.mp3`、`carrito_golf_motor_loop.wav`），未做重命名或转码。
`music/radio` 与 `sfx` 即为按资源用途划分的类别。

| 分类 | 文件数 | 体积 | 格式 | 时长 |
|---|---:|---:|---|---:|
| 电台音乐 | 40 | 172.95 MB | MP3，173–193 kbps，48 kHz，立体声 | 129.3 分钟 |
| 音效 | 331 | 116.85 MB | WAV PCM s16le，48 kHz，单/双声道 | 10.7 分钟 |
| 元数据 | 2 | 119.0 KB | JSON | — |
| 演示视频 | 2 | 1.87 MB | MP4 / H.264（无音轨） | 20.0 秒 |
| **合计** | **375** | **291.8 MB** | — | — |

## 4. 完整性与可播放性验证

对 375 个输出文件逐一执行了以下检查，结果 **0 个问题、0 缺失、0 多余**：

| 检查项 | 方法 | 结果 |
|---|---|---|
| 数量 | 与 `game.pak` 索引条目数对比 | 375/375 一致 |
| 字节一致 | 重新从 pak 解密读取，与磁盘文件比对 SHA-256 | 375/375 一致 |
| 文件头 | MP3 检查 `ID3`/MPEG sync；WAV 检查 `RIFF….WAVE` 与 `fmt `/`data` 块 | 371/371 通过 |
| 可解析 | `ffprobe` 读取格式、编码、采样率、声道、时长 | 371/371 通过 |
| 可完整解码 | `ffmpeg -v error -xerror -i <file> -f null -` 整段解码，stderr 为空 | 371/371 通过 |
| 时长交叉校验 | MP3 时长与 `canciones.json` 的 `dur` 对比 | 最大偏差 0.000021 秒 |
| 命名 | 与索引中的 basename 对比 | 无重名、无改名 |

音乐编码为 MP3（48 kHz 立体声），音效为未压缩 PCM WAV（48 kHz），均可由常见播放器直接播放。
`manifest.json` / `manifest.csv` 记录了每个文件的 SHA-256，可复现上述校验。

## 5. 文件清单

### 5.1 电台音乐（40）

| 文件 | 曲名 | 语言 | 时长 | 大小 | 码率 |
|---|---|---:|---:|---:|---:|
| a-pretty-good-day.mp3 | A Pretty Good Day | en | 3:06 | 4.18 MB | 188 kbps |
| amazing-nipple.mp3 | Amazing Nipple | en | 3:53 | 5.03 MB | 181 kbps |
| apple-at-breakfast.mp3 | Apple at Breakfast | en | 3:01 | 4.13 MB | 192 kbps |
| apretujame-el-huevo-derecho-con-tu-mano-izquierda.mp3 | Apretújame el huevo derecho con tu mano izquierda | es | 2:56 | 3.69 MB | 176 kbps |
| belly-button-bluetooth.mp3 | Belly Button Bluetooth | en | 3:02 | 4.09 MB | 188 kbps |
| both-of-them-itch.mp3 | Both of Them Itch | en | 4:08 | 5.68 MB | 192 kbps |
| carrots-on-my-nipples.mp3 | Carrots on My Nipples | en | 3:58 | 5.44 MB | 192 kbps |
| esta-calentita.mp3 | Está Calentita | es | 3:48 | 5.21 MB | 192 kbps |
| every-time-i-blow-i-fart.mp3 | Every Time I Blow, I Fart | en | 3:54 | 5.17 MB | 185 kbps |
| fruit-salad.mp3 | Fruit Salad | en | 4:03 | 5.56 MB | 192 kbps |
| handstand-poop.mp3 | Handstand Poop | en | 2:46 | 3.73 MB | 189 kbps |
| hard-boiled-egg-and.mp3 | Hard-Boiled Egg and Jam | en | 3:52 | 5.16 MB | 186 kbps |
| hemorrhoids.mp3 | Hemorrhoids | en | 2:43 | 3.73 MB | 192 kbps |
| i-trip-on-them.mp3 | I Trip On Them | en | 3:20 | 4.57 MB | 192 kbps |
| la-lionesa-me-da-diarrea.mp3 | La Lionesa Me Da Diarrea | es | 2:25 | 3.24 MB | 188 kbps |
| left-ball-itch.mp3 | Left Ball Itch | en | 4:03 | 5.41 MB | 187 kbps |
| light-above-your-doorway.mp3 | Light Above Your Doorway | en | 4:10 | 5.30 MB | 178 kbps |
| me-clave-la-tijera.mp3 | Me Clavé la Tijera | es | 3:46 | 5.08 MB | 188 kbps |
| me-introduci-un-intercomunicador-en-el-culo.mp3 | Me introducí un intercomunicador en el culo | es | 1:50 | 2.47 MB | 189 kbps |
| me-pica-el-ano.mp3 | Me Pica El Ano | es | 2:36 | 3.57 MB | 192 kbps |
| me-quedo-en-bolas.mp3 | Me quedo en bolas | es | 3:31 | 4.63 MB | 184 kbps |
| mi-abuela-es-tartamuda-y-negra.mp3 | Mi abuela es tartamuda y negra | es | 2:08 | 2.73 MB | 179 kbps |
| mi-prepucio-se-desfiguro.mp3 | Mi Prepucio Se Desfiguró | es | 3:54 | 5.15 MB | 185 kbps |
| my-cheeks-shake-when-i-pee.mp3 | My Cheeks Shake When I Pee | en | 2:38 | 3.62 MB | 192 kbps |
| my-farts-answer-my-questions.mp3 | My Farts Answer My Questions | en | 3:03 | 4.07 MB | 187 kbps |
| nice-to-meet-you-roach.mp3 | Nice to Meet You, Roach | en | 4:12 | 5.82 MB | 193 kbps |
| peanut-butter-pee.mp3 | Peanut Butter Pee | en | 2:48 | 3.69 MB | 185 kbps |
| pubic-fade.mp3 | I Gave My Pubic Hair A Fade | en | 3:39 | 4.84 MB | 185 kbps |
| push-up-tickle.mp3 | Push-Up Tickle | en | 3:43 | 5.11 MB | 192 kbps |
| screwdriver-polka.mp3 | Screwdriver Polka | en | 2:27 | 3.09 MB | 176 kbps |
| smooth-ass.mp3 | Smooth Ass | en | 2:21 | 3.22 MB | 192 kbps |
| solo-quiero-mortadela-en-los-pezones.mp3 | Solo quiero mortadela en los pezones | es | 3:12 | 3.99 MB | 175 kbps |
| super-mega-gay.mp3 | Super Mega Gay | en | 2:52 | 3.86 MB | 188 kbps |
| tangerine.mp3 | Tangerine | en | 3:08 | 4.29 MB | 192 kbps |
| tengo-torcion-testicular.mp3 | Tengo torcion testicular | es | 2:09 | 2.67 MB | 173 kbps |
| the-forest-of-my-soul.mp3 | The Forest of My Soul | en | 4:02 | 5.19 MB | 180 kbps |
| the-happiest-man-in-the-room.mp3 | The Happiest Man in the Room | en | 2:35 | 3.56 MB | 192 kbps |
| the-table-is-brown.mp3 | The Table Is Brown | en | 2:48 | 3.81 MB | 191 kbps |
| two-butts-one-beautiful-day.mp3 | Two Butts, One Beautiful Day | en | 3:27 | 4.56 MB | 185 kbps |
| wrong-pill.mp3 | Wrong Pill | en | 3:21 | 4.60 MB | 192 kbps |

### 5.2 音效（331）

全部位于 `extracted/audio/sfx/`，完整文件名、大小与 SHA-256 见 `manifest.csv`。按用途前缀可快速定位：

| 前缀组 | 数量 | 示例 |
|---|---:|---|
| `carrito_golf_*` | 15 | 电机、刹车、漂移、上下车 |
| `pesca_*` | 19 | 抛竿、收线、鱼上钩、鱼篓 |
| `motor_*` / `zt_motor_*` | 21 | 启动、怠速、熄火、过热 |
| `pasos_*` | 7 | 草地、泥地、木地板、砂石脚步 |
| `sopla*` / `bordeadora_*` / `cortadora_*` | 21 | 吹叶机、割草机、修边机 |
| `bate_*` / `golf_*` / `malabar_*` | 22 | 击打、高尔夫、抛接 |
| `lata_*` / `bolsa_*` / `bidon_*` | 39 | 易拉罐、塑料袋、油桶 |
| `agua_*` / `nadar_*` / `balsa_*` / `bote_*` | 21 | 水声、游泳、木筏、小船 |
| `dj_*` / `nafta_*` / `parrilla_*` / `asado_*` | 19 | DJ 特效、汽油火焰、烧烤 |
| 其余（UI、动物、人声、车辆等） | 147 | `ui_click`、`gaviota`、`eructo`、`tractor_*` |

完整列表：

`	ext
aerosol_agarrar.wav                                   116492 B
aerosol_agitar.wav                                    182444 B
aerosol_guardar.wav                                    88364 B
aerosol_piso.wav                                      116492 B
aerosol_rociar_loop.wav                               756524 B
agua_muelle_loop.wav                                 1493804 B
agua_orilla_loop.wav                                 2515244 B
ahh.wav                                               284204 B
ambiente_patio_loop.wav                              3974444 B
arena_ruedas_loop.wav                                1144364 B
arrastre_barro_loop.wav                               775724 B
asado_tapa_abrir.wav                                  245804 B
asado_tapa_cerrar.wav                                 245804 B
bajar_tractor.wav                                     284204 B
balsa_agua_loop.wav                                  1647404 B
balsa_baranda_golpe.wav                               192044 B
balsa_casco_golpe.wav                                 192044 B
balsa_manivela_loop.wav                               591404 B
balsa_rampa_muelle.wav                                192044 B
balsa_rampa_tierra.wav                                192044 B
balsa_trinquete.wav                                   116492 B
bate_chapa.wav                                         94136 B
bate_coco.wav                                          44872 B
bate_fruta.wav                                         69728 B
bate_lata_alu.wav                                     128888 B
bate_lata.wav                                         165156 B
bate_persona.wav                                       50000 B
bate_piso.wav                                          38064 B
bate_swing.wav                                        149476 B
bate_toc.wav                                           67848 B
bidon_agarrar.wav                                     192044 B
bidon_apoyar_parrilla.wav                             162068 B
bidon_cae_lejos.wav                                   275796 B
bidon_dejar.wav                                       192044 B
bidon_escombros.wav                                   535068 B
bidon_explosion_bola.wav                              414016 B
bidon_explosion_fuego.wav                            1105576 B
bidon_explosion_golpe.wav                             409920 B
bidon_explosion_retumbo.wav                           961820 B
bidon_explosion.wav                                   623348 B
bidon_inflarse.wav                                    763784 B
bidon_silbido_loop.wav                                700844 B
billetes.wav                                          104932 B
birome_circulo.wav                                    111588 B
bolsa_agua.wav                                        251564 B
bolsa_atar.wav                                        192044 B
bolsa_cae.wav                                         116492 B
bolsa_chapa.wav                                        47172 B
bolsa_choque.wav                                      103724 B
bolsa_desatar.wav                                     116492 B
bolsa_desplegar.wav                                   116492 B
bolsa_empujar_pie.wav                                 116492 B
bolsa_enrollar.wav                                    180524 B
bolsa_gancho.wav                                      107564 B
bolsa_llena.wav                                       116492 B
bolsa_manotazo.wav                                    116492 B
bolsa_rollo_cortar.wav                                116492 B
bolsa_rueda.wav                                       192044 B
bolsa_sacar.wav                                       136364 B
bolsa_sacudir.wav                                     116492 B
bolsazo.wav                                           116492 B
bordeadora_alta_loop.wav                             1105964 B
bordeadora_apagado.wav                                384044 B
bordeadora_arranque.wav                               553004 B
bordeadora_corte_loop.wav                            1105964 B
bordeadora_golpe.wav                                  115244 B
bordeadora_ralenti_loop.wav                          1105964 B
bordeadora_tiron.wav                                  192044 B
bote_agua_loop.wav                                   1301804 B
bote_casco_golpe.wav                                  116492 B
bote_ola.wav                                          192044 B
bote_paso.wav                                         116492 B
boton_negado.wav                                      115244 B
brasas_pasto_loop.wav                                 524204 B
caja_plata.wav                                         99696 B
camioneta_andando_loop.wav                            687404 B
camioneta_arranca.wav                                 553012 B
camioneta_frena.wav                                   214856 B
camioneta_puerta_caja.wav                             105800 B
camioneta_ralenti_loop.wav                            687404 B
carbon_bolsa_agarrar.wav                              245804 B
carbon_bolsa_dejar.wav                                230444 B
carrito_bajarse.wav                                   131852 B
carrito_bolsa.wav                                      96044 B
carrito_caerse.wav                                    131852 B
carrito_chapa_loop.wav                                697484 B
carrito_enganche.wav                                  116492 B
carrito_golf_arranque.wav                             384044 B
carrito_golf_bocina.wav                               184364 B
carrito_golf_cae.wav                                   99884 B
carrito_golf_derrape_asfalto_loop.wav                 614368 B
carrito_golf_derrape_pasto_loop.wav                   694732 B
carrito_golf_frena.wav                                326444 B
carrito_golf_golpe.wav                                 96044 B
carrito_golf_llave.wav                                 40364 B
carrito_golf_motor_carga_loop.wav                     874200 B
carrito_golf_motor_loop.wav                          1102124 B
carrito_golf_palanca.wav                               49964 B
carrito_golf_pozo.wav                                  71468 B
carrito_golf_rodar_duro_loop.wav                      799492 B
carrito_golf_rodar_pasto_loop.wav                     499244 B
carrito_golf_suspension.wav                            78764 B
carrito_golpe.wav                                      95276 B
carrito_manija_agarrar.wav                            116492 B
carrito_manija_piso.wav                               116492 B
carrito_rodar_losa_loop.wav                           692972 B
carrito_rodar_pasto_loop.wav                          698156 B
carrito_subirse.wav                                   211628 B
charco_chapoteo.wav                                   116684 B
chiquito_bocina.wav                                    54764 B
choque_arbol.wav                                      284204 B
choque_bandera.wav                                    245804 B
choque_madera.wav                                     284204 B
choque_metal.wav                                      284204 B
chorreando.wav                                        564864 B
chq_carrito_frena.wav                                 284204 B
chq_cinchas_sueltas.wav                                40364 B
chq_trailer_rampa_baja.wav                            372524 B
chq_trailer_rampa_sube.wav                            268844 B
cigarro_apagado.wav                                   116492 B
coco_agua.wav                                         131852 B
coco_cabeza.wav                                       123124 B
coco_cae_arena.wav                                    170252 B
coco_cae_pasto.wav                                     93492 B
coco_palmera.wav                                      165368 B
colilla.wav                                           192044 B
cono_cae.wav                                           93496 B
cono_golpe.wav                                         70368 B
cortadora_alas_motor.wav                              278444 B
cortadora_alas_no.wav                                  49792 B
cortadora_alas_tope_abajo.wav                         119084 B
cortadora_alas_tope_arriba.wav                         82412 B
cortadora_tiro_enganche.wav                            81212 B
cortadora_tiro_loop.wav                               710444 B
corte_pasto_loop.wav                                 1105964 B
cuchillas_loop.wav                                   1159724 B
derrape_mojado_loop.wav                               969644 B
derrape_tiron.wav                                     157200 B
dj_estrobo.wav                                         15912 B
dj_fuego_armar.wav                                    131852 B
dj_fuego_chorro.wav                                   259056 B
dj_humo.wav                                           531912 B
dj_pad.wav                                            102420 B
dron_agarrar.wav                                      116492 B
dron_bateria_baja.wav                                 101804 B
dron_choque.wav                                       192044 B
dron_despegue.wav                                     316840 B
dron_golpe.wav                                         78764 B
dron_interruptor.wav                                   26348 B
dron_pitidos.wav                                       97772 B
dron_ralenti_loop.wav                                 100264 B
dron_vuelo_loop.wav                                   772556 B
enano_ceramica.wav                                    284204 B
enano_patada.wav                                      115244 B
enano_pedacitos.wav                                   245804 B
encendedor.wav                                        284204 B
eructo.wav                                            284204 B
escalera_peldano.wav                                  131852 B
esparcidora_barra_piso.wav                            192044 B
esparcidora_desenganchar.wav                          192044 B
esparcidora_disco_loop.wav                            768044 B
esparcidora_enganchar.wav                             192044 B
esparcidora_granitos_loop.wav                         768044 B
esparcidora_palanca.wav                               192044 B
esparcidora_rellenar.wav                              192044 B
exhalar.wav                                           384044 B
fogata_loop.wav                                      1509164 B
freno_mano_soltar.wav                                 101784 B
freno_mano_tirar.wav                                  115244 B
fueraborda_andando_loop.wav                          1205804 B
fueraborda_apagado.wav                                284204 B
fueraborda_arranque.wav                               456048 B
fueraborda_ralenti_loop.wav                          1205804 B
fueraborda_tiron.wav                                  170252 B
gaviota.wav                                           587244 B
golf_bolsa.wav                                        245804 B
golf_borde.wav                                        115244 B
golf_copa.wav                                         184364 B
golf_driver.wav                                       192044 B
golf_pique.wav                                         26924 B
golf_putter.wav                                       115244 B
golf_splash.wav                                       245804 B
golf_swing.wav                                         96044 B
golpe_tablero.wav                                     192044 B
grunido.wav                                           192044 B
hipo.wav                                              115244 B
hojas_rafaga.wav                                      960044 B
lata_abrir.wav                                        284204 B
lata_agarrar.wav                                      192044 B
lata_aplastar.wav                                     284204 B
lata_apoyar.wav                                       192044 B
lata_chapa.wav                                         66760 B
lata_losa.wav                                         230444 B
lata_pasto.wav                                        192044 B
lata_planchada.wav                                    130604 B
lata_tacho_adentro.wav                                245804 B
lata_tacho_borde.wav                                  245804 B
lata_tacho_pared.wav                                  130604 B
llave.wav                                             115244 B
luces_switch.wav                                      115244 B
madera_crujido.wav                                    116492 B
malabar_fruta_losa.wav                                115244 B
malabar_fruta_rueda.wav                               337964 B
malabar_manotazo.wav                                  130604 B
malabar_palma.wav                                     115244 B
malabar_tiro.wav                                      115244 B
masticar.wav                                          322604 B
microfono_llave.wav                                    35372 B
moto_lejana.wav                                       960044 B
motor_ahogado.wav                                     491564 B
motor_alto_loop.wav                                  1159724 B
motor_apagado.wav                                     591404 B
motor_arranque_falla.wav                              591404 B
motor_arranque.wav                                    768044 B
motor_caliente_tics.wav                              1167404 B
motor_esfuerzo_loop.wav                              1159724 B
motor_medio_loop.wav                                 1159724 B
motor_petardeo.wav                                    192044 B
motor_ralenti_loop.wav                               1159724 B
motor_sin_nafta.wav                                   591404 B
nadar_bajo_agua_loop.wav                             1340204 B
nadar_bocanada.wav                                    284204 B
nadar_brazada.wav                                     192044 B
nadar_burbujas.wav                                    192044 B
nadar_chapuzon.wav                                    318156 B
nadar_crol.wav                                        192044 B
nadar_salir.wav                                       284204 B
nadar_vadear_loop.wav                                1105964 B
nafta_bola_fuego.wav                                  714064 B
nafta_carga_loop.wav                                  898604 B
nafta_chisporroteo.wav                                384044 B
nafta_chorro_loop.wav                                 700844 B
nafta_fuego_rugido_loop.wav                           731564 B
nafta_llamarada_chica.wav                             227912 B
nafta_llamarada_grande.wav                            906776 B
pajaro.wav                                            591404 B
palanca_plato.wav                                     192044 B
papel_arrancar.wav                                    245804 B
papel_bollo.wav                                       245804 B
parlante_apoyar.wav                                    96812 B
parlante_levantar.wav                                 112556 B
parlante_prender.wav                                  116492 B
parlante_tecla.wav                                     24236 B
parrilla_gas_chispa.wav                               115048 B
parrilla_gas_encender.wav                             192044 B
parrilla_gas_llama_loop.wav                           668204 B
parrilla_gas_perilla.wav                               54504 B
parrilla_tapa_golpe.wav                               192044 B
pasos_arena.wav                                      1374764 B
pasos_madera.wav                                      798764 B
pasos_pasto_corto.wav                                 798764 B
pasos_pasto_largo.wav                                 798764 B
pasos_pasto_tirado.wav                                549164 B
pasos_piedra.wav                                      798764 B
pasos_tierra.wav                                      798764 B
pesca_agua_mover_loop.wav                             869804 B
pesca_balde.wav                                       170252 B
pesca_bolsillo.wav                                     33012 B
pesca_boya.wav                                        131852 B
pesca_canasta_entra.wav                               115244 B
pesca_carrete_loop.wav                                837164 B
pesca_estirar.wav                                      30388 B
pesca_freno_loop.wav                                  568364 B
pesca_gotas.wav                                        26924 B
pesca_heladerita.wav                                  217296 B
pesca_lance.wav                                       230444 B
pesca_pelota_cae.wav                                   67260 B
pesca_pelota_canasta.wav                              115244 B
pesca_pez_coletea.wav                                 376736 B
pesca_pez_salta.wav                                   225288 B
pesca_pique.wav                                       131852 B
pesca_sacar.wav                                       138912 B
pesca_soltar.wav                                      170252 B
pesca_tanza_corte.wav                                 116492 B
pitada.wav                                            491564 B
porton_abrir.wav                                      267304 B
porton_golpe.wav                                       70236 B
punetazo_aire.wav                                     131852 B
punetazo_arbol.wav                                    131852 B
punetazo_cara.wav                                     131852 B
punetazo_chapa.wav                                    131852 B
punetazo_cuerpo.wav                                   125816 B
punetazo_madera.wav                                   131852 B
punetazo_pared.wav                                    131852 B
rc_golpe.wav                                          116492 B
rc_interruptor.wav                                     22124 B
rc_tobillo.wav                                         99116 B
rc_vuelco.wav                                          72236 B
recortes_descarga_loop.wav                           1159724 B
rele_arranque.wav                                     115244 B
removedor_rociar_loop.wav                             745004 B
revista_vuelta.wav                                    111404 B
rodado_pasto_loop.wav                                1159724 B
ropa_compra.wav                                       192044 B
ropa_poner.wav                                        131264 B
ruedas_barro_loop.wav                                 798764 B
sixpack_agarrar.wav                                   115244 B
soga_atar.wav                                         192044 B
soga_soltar.wav                                       192044 B
soplahojas_aire_loop.wav                              519500 B
soplahojas_apagar.wav                                 282284 B
soplahojas_arranca.wav                                284204 B
soplahojas_cuerda_vuelve.wav                           97196 B
soplahojas_dejar.wav                                  116492 B
soplahojas_fondo_loop.wav                             514892 B
soplahojas_ralenti_loop.wav                           518732 B
soplahojas_tose.wav                                   120620 B
subir_tractor.wav                                     284204 B
telefono_colgar.wav                                    72080 B
telefono_levantar.wav                                  46012 B
tos.wav                                               491564 B
tractor_chapuzon.wav                                  399404 B
tractor_entra_agua.wav                                245804 B
trago.wav                                             384044 B
turbo_flutter_1.wav                                   357164 B
turbo_flutter_2.wav                                   214124 B
turbo_instalar.wav                                    119860 B
turbo_sacar.wav                                       227464 B
ui_click.wav                                          115244 B
ui_hover.wav                                          115244 B
volante_papel.wav                                     115872 B
zt_motor_ahogado.wav                                  362260 B
zt_motor_alto_loop.wav                                843500 B
zt_motor_apagado.wav                                  514604 B
zt_motor_arranque_falla.wav                           413068 B
zt_motor_arranque.wav                                 766520 B
zt_motor_esfuerzo_loop.wav                           1072364 B
zt_motor_medio_loop.wav                              1030508 B
zt_motor_petardeo.wav                                 170252 B
zt_motor_ralenti_loop.wav                            1051052 B
zt_motor_sin_nafta.wav                                383436 B
`

### 5.3 元数据与演示视频

| 文件 | 来源 | 说明 |
|---|---|---|
| `metadata/canciones.json` | `assets/radio/canciones.json` | 40 首曲目的文件名、标题、时长、增益、LUFS、语言 |
| `metadata/pulsos.json` | `assets/radio/pulsos.json` | 电台节奏/脉冲配置 |
| `demo-video/hover_golf.mp4` | `assets/demo/hover_golf.mp4` | 9.9 秒 H.264 演示视频，无音轨 |
| `demo-video/hover_isla.mp4` | `assets/demo/hover_isla.mp4` | 10.1 秒 H.264 演示视频，无音轨 |

## 6. 复现与说明

```bash
npm test                       # 先确认 omlpak 自身正常
node src/cli.js info  game.pak # 查看容器信息与密钥匹配
```

- 本次解包只读取 `game.pak`，未修改游戏目录中的任何文件。
- 输出位于 `extracted/`，该目录被 `.gitignore` 忽略；如需提交请自行 `git add -f`，
  但请注意游戏音频的版权归属。
- 若游戏更新导致密钥变化，`info` 会报索引解密失败，需按
  [key-recovery.md](key-recovery.md) 重新获取密钥后用 `--key <hex>` 解包。
- `manifest.json` 中每个文件都带有 `sha256`、`sha256Extracted`、`probe`、`decodable`
  字段，可用于比对重新解包的结果。
