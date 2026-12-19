/** Which 3D model stands for which iRacing car.
 *
 *  One model per class of car, built for this app in Blender (scripts/cars) and
 *  true to size, plus a Formula 1 car and an MX-5 that were there before. iRacing
 *  names its cars freely — "Porsche 963 GTP" is a prototype, "McLaren MP4-12C GT3"
 *  a GT3 and "McLaren MP4-30" a Formula 1 car — so the rules below are read from
 *  the top and the first that fits wins: the narrow ones come first. */

/** How to read a car model: its parts by name */
export interface CarModelParts {
  corner: RegExp   // capture group 1 is the corner: LF | RF | LR | RR
  spin: RegExp     // turns with the wheel
  tyre: RegExp     // of those, the ones that take the tyre temperature colour
  hide: RegExp     // never drawn
  glass: RegExp    // dark tinted glass
  lamp: RegExp     // brake lights
  head: RegExp     // headlights — lit rather than darkened
  /** Materials that take the lap colour. Everything else — carbon, rubber,
   *  metal, glass — keeps its own, which is most of what makes a car look built
   *  rather than dipped in paint. */
  paint: RegExp
  /** Of the rest, the ones that keep their own look — lamps and lenses. The
   *  others go satin black, rims graphite and glazing dark tinted glass: a
   *  livery's white trim does nothing for a car painted in a lap colour. */
  keep?: RegExp
}
export interface CarModelSpec {
  url: string
  /** A single-seater: longer and narrower than a GT car, no bonnet to look over */
  openWheel: boolean
  parts: CarModelParts
  /** Metres to scale the model's width to. Left out for one that is true to size */
  width?: number
  /** Where the camera behind the driver's head sits, in metres from the middle of
   *  the car, for a single-seater true to size */
  halo?: { y: number; z: number }
}

const NEVER = /(?!)/
const F1_PARTS: CarModelParts = {
  corner: /_(LF|RF|LR|RR)_/,
  spin:   /^(TYRE|RIM|DISC)_/,
  tyre:   /^TYRE_/,
  hide:   NEVER,
  glass:  NEVER,
  // No brake lights on a formula car; its rain light stands in, so braking
  // still shows from behind
  lamp:   /^RAINLIGHT_/,
  head:   NEVER,
  paint:  /^Paint$/,
  // Its materials were made for this viewer already
  keep:   /./,
}
const MX5_PARTS: CarModelParts = {
  ...F1_PARTS,
  glass:  /^GLASS_|^Glass$/,
  lamp:   /^TAILLIGHT_/,
  head:   /^HEADLIGHT_/,
  // Lenses and what sits behind them keep their look; the rest is made for
  // this viewer already
  keep:   /Light|LampHousing|Trim|Rubber|RimMetal/,
}
/** The contract of scripts/cars/kit.py */
const OWN_PARTS: CarModelParts = { ...MX5_PARTS, keep: /^(?!Glass$)/ }

const own = (name: string, halo?: { y: number; z: number }): CarModelSpec =>
  ({ url: `/carmodels/classes/${name}.glb`, openWheel: !!halo, parts: OWN_PARTS, halo })

const CAMERA = { y: 1.4, z: -0.55 }
export const CAR_MODELS = {
  // A current formula car, stripped of its livery, cockpit and decals and
  // compressed by scripts/prepare-car-model.mjs
  f1: { url: '/carmodels/f1-2025/f1.glb', openWheel: true, parts: F1_PARTS, width: 2.0 } as CarModelSpec,
  // A Mazda MX-5 race car, straightened, split into paint and trim and
  // compressed by scripts/prepare-mx5-model.mjs
  mx5: { url: '/carmodels/mx5/mx5.glb', openWheel: false, parts: MX5_PARTS } as CarModelSpec,

  indycar: own('indycar', CAMERA),
  formula_mid: own('formula_mid', CAMERA),          // Super Formula, F3, Indy NXT
  formula_junior: own('formula_junior', CAMERA),    // F4, USF2000
  formula_ford: own('formula_ford', CAMERA),        // no wings: Formula Ford, Vee

  gt3_front: own('gt3_front'), gt3_mid: own('gt3_mid'), gt3_rear: own('gt3_rear'),
  gt4: own('gt4'),
  gtp: own('gtp'), lmp2: own('lmp2'), lmp3: own('lmp3'), sports_racer: own('sports_racer'),
  touring: own('touring'), coupe: own('coupe'), supercar: own('supercar'), rallycross: own('rallycross'),

  nascar_cup: own('nascar_cup'), stock_car: own('stock_car'), nascar_truck: own('nascar_truck'),
  street_stock: own('street_stock'), legends: own('legends'),
  sprint_car: own('sprint_car'), dirt_late_model: own('dirt_late_model'),
}
export type CarClass = keyof typeof CAR_MODELS

const RULES: [RegExp, CarClass][] = [
  // Short ovals and dirt
  [/legends/i, 'legends'],
  [/street stock|mini stock/i, 'street_stock'],
  [/sprint|midget|silver crown/i, 'sprint_car'],
  [/dirt|ump modified|big block/i, 'dirt_late_model'],
  [/\btrucks?\b|silverado|tundra|f-?150|ram 1500|\bpro ?[24]\b/i, 'nascar_truck'],

  // Single-seaters: Formula Ford and Vee, then the junior ones, then up
  [/formula (ford|vee)|\bray\b|\bff ?1600\b|lotus 49/i, 'formula_ford'],
  [/\bf4\b|formula 4|usf|skip barber|renault 2\.0|\bfr ?2\.0/i, 'formula_junior'],
  [/indy ?pro|indy ?(nxt|lights)|il-?15|super ?formula|sf ?23|\bsf ?lights|\bf ?3\b|f317|formula (3|three)|renault 3\.5|\bfr ?3\.5/i, 'formula_mid'],
  [/ir-?18|ir-?05|dw-?12|indy ?car/i, 'indycar'],

  // Sports cars by their class, which iRacing puts in most names
  [/gt4|cayman/i, 'gt4'],
  [/lmp3|js ?p3/i, 'lmp3'],
  [/lmp2|oreca|p217|hpd|arx-?01/i, 'lmp2'],
  [/gtp|hypercar|lmdh|lmp1|\b963\b|499p|\b919\b|\br18\b|arx-?06|v-?series|hybrid v8|prototype|\bdp\b/i, 'gtp'],
  [/radical|\bsr-?(8|10)\b|spec racer|\bsrf\b/i, 'sports_racer'],
  [/supercars?\b|falcon|commodore|holden/i, 'supercar'],
  [/rallycross|\bgrc\b|\bwrc?x?\b|\bsti\b|beetle|fiesta/i, 'rallycross'],
  [/mx-?5|miata|mazda/i, 'mx5'],
  [/gr86|bmw m2|solstice|\bbrz\b/i, 'coupe'],
  [/\btcr\b|rs ?3|civic|elantra|veloster|jetta|clio|audi 90|optima|corolla|cruze|stock car pro/i, 'touring'],
  [/porsche|\b911\b|\bruf\b/i, 'gt3_rear'],
  [/ferrari|audi r8|lamborghini|huracan|mclaren.*(gt3|720|12c)|ford gt\b|\bnsx\b|z06|c8\.?r/i, 'gt3_mid'],

  [/formula|\bf1\b|w1[0-9]\b|mp4|fw31|williams|lotus 79|brabham/i, 'f1'],

  // The rest of NASCAR: the Cup cars of today, and everything before and below
  [/next ?gen|nascar cup|cup series/i, 'nascar_cup'],
  [/nascar|xfinity|arca|late model|modified|stock car|impala|monte carlo|thunderbird|grand prix|lesabre|\bsrx\b|national/i, 'stock_car'],
  [/dallara/i, 'formula_mid'],
]

/** The class of a car, from its iRacing screen name. What is left over once every
 *  rule has passed is a front-engined GT car: Mercedes, BMW, Aston Martin, Mustang. */
export function carClass(carName: string): CarClass {
  return RULES.find(([re]) => re.test(carName))?.[1] ?? 'gt3_front'
}
export const modelForCar = (carName: string): CarModelSpec => CAR_MODELS[carClass(carName)]
