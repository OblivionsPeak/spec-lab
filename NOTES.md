# NOTES — spec map channel semantics research

Researched 2026-07-06 before baking any assumptions into the calibration set.

## Confirmed channel semantics (iRacing PBR spec map)

Sources agree on R and G. The **blue channel is where sources diverge** — see below.

| Channel | Meaning | Value convention |
|---|---|---|
| **R** | Metallic | 0 = non-metallic (dielectric), 255 = fully metallic. Values in between are legal ("or something in-between" per iRacing). |
| **G** | Roughness | **0 = smooth/mirror, 255 = rough/dull.** Note this is *roughness*, not glossiness — inverted from what many painters expect. |
| **B** | Clear coat | Controls the clear coat layer on top of the paint. iRacing's own template guidance says keep it white (255) unless deliberately altering the coat. |
| **A** | Specular mask | Turns environment/lighting effects on/off per pixel. 32-bit TGA required to carry it; 24-bit TGA (no alpha) is also accepted. |

### Sources

1. **iRacing official — Paint Textures** (<https://www.iracing.com/custom-paint-textures/>):
   - R = Metallic: "This greyscale texture tells the sim if the pixel is metallic or not, or something in-between." White = metallic, black = non-metallic.
   - G = Roughness: "white (255,255,255 rgb) is very rough, and therefore isn't very reflective. Black (0,0,0) is totally smooth and therefore very reflective."
   - B = Clear coat.
   - A = Specular mask: "a mask to allow you to turn off environment effects on parts of an object."
   - File: `car_spec_<custid>.tga`, 24-bit (no alpha) or 32-bit (with alpha). Sim converts to `.mip` internally.
2. **Bsimracing spec map tutorial** (<https://www.bsimracing.com/iracing-tutorial-how-to-use-custom-spec-maps/>):
   - Agrees on R/G/A. Says **B is "unused; typically filled with white"** — this conflicts with iRacing's own "clear coat" description and is one of the things this project should settle empirically.
   - Practical note: "metallic albedo colors need to be MUCH lighter than normal since metallic pixels appear darker in-game." Chrome = near-white diffuse + full metallic + low roughness.
3. **Trading Paints — Paint Builder finishes (beta)** (<https://help.tradingpaints.com/paint-builder/changing-the-finish-of-paint-builder-layers/>):
   - Presets: Normal, Glossy, Flat, Matte, Semi-Metallic, Metallic, Chrome, plus **Custom with three sliders: metallic, roughness, clearcoat** — i.e. Trading Paints also treats B as clearcoat. No published RGB values per preset.
4. **Clearcoat** (this user's own tool, `C:\Users\onegu\clearcoat\js\engine.js`): already encodes `R = metallic, G = roughness, B = clearcoat strength` and keeps B white by default, matching the official doc.

## Confirmed vs uncertain

**Confirmed (multi-source):**
- R = metallic (0 → 255, dielectric → metal), G = roughness (0 = smooth), A = spec mask.
- 2048×2048 TGA, `car_spec_<custid>.tga`, 32-bit for alpha.
- Metallic darkens the diffuse color noticeably in-sim.

**Uncertain — exactly what this project measures:**
- **B channel**: "clear coat" (iRacing, Trading Paints) vs "unused" (Bsimracing). The user's earlier pearlescent reverse-engineering suggests B interacts with view-angle color response (flip/pearl effects likely emerge from clearcoat + metallic interplay). The B sweep in the calibration set is designed to settle this.
- The actual **transfer curves**: nobody publishes what a spec value of, say, R=128 does quantitatively. All community guidance is binary ("white or black"). Mapping the mid-range response is the entire point of spec-lab.
- Whether channels are **independent** or interact (hence the combined R×G matrix sweep).
- How much **tone mapping / auto exposure** in the sim distorts measurements — the shooting protocol pins as much of this down as possible, but residual tone-mapping is a known confound.

## Terminology note

The task brief's folklore ("B = special effects layer used by pearlescent/flip") was **not** confirmed by any current source; the best-supported reading is B = clearcoat, and pearl/flip appearance is an emergent combination (high B + high R + low G + specific diffuse hues). Treat B-as-pearl as a hypothesis to test, not a fact.
