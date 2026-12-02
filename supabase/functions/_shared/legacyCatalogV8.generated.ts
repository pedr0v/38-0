// Catalog revision A (v8-legacy): the sha256 of the `pools` of each v8 replay pool file, generated
// once from the v8 export of the release that was live when v8 rooms started. Frozen: there is no
// generator to rerun. tests/legacy-catalog-v8-alias.test.ts compares it with the export of every
// commit, and the replay-pools upload refuses a v8 alias that is not A
// (scripts/build-engine-bundle-upload.mjs). New v8 squads are a new catalog revision, never an edit here.
export const LEGACY_V8_DIGESTS: Readonly<Record<string, string>> = {
  "br": "733a05523b6a9c2eefc61810df4ab8416667a3827430d602d5210066e2223fc1",
  "ch": "2fcd4d6c3a5dd0f27b9dfd4bce24a79c225ddb2bc7eee0d99e5c6f9dec384a03",
  "en": "ad0fb5efd2627679ea5aaceffe3218a67658987914741a6036851d9cbbb48fa3",
  "euro": "d77af108344d317d3bbb49dc637aaac2f1110d5d5fc268223541647d43a56a00",
  "lib": "e77f31da7a2cd0f9f229bd1f86b2c9fc67738ef466de689284b8dcbf790d80d2",
  "multi-argentina": "6237f143b4ed6d70e91222c3a523b251353e9047d0bead138aed263fa821c47a",
  "multi-brasileirao": "0317019c43ca39ec2f343cf5209eda5fe0eb82edb92a592e7bbe2d143d480d77",
  "multi-brasileirao2026": "72590617015342830179f2d361e9d06befd4d02201963d710f251554b169e28c",
  "multi-brasileirao_knockout": "0317019c43ca39ec2f343cf5209eda5fe0eb82edb92a592e7bbe2d143d480d77",
  "multi-bundesliga": "88a487d6d3a9a2ca3b9d70d9fc6104550793d0904ec85da39e6c5968cccde3eb",
  "multi-champions": "2fcd4d6c3a5dd0f27b9dfd4bce24a79c225ddb2bc7eee0d99e5c6f9dec384a03",
  "multi-clubworldcup": "7a1931d574f27daebb3c2d2bbbb257ff08291c67d2da057c1372ee984ed403d5",
  "multi-copaamerica": "6a5d086bf501306d3234bea67115433bbab5ca25e69ed852009cc87e3240121b",
  "multi-copadobrasil": "202846abc81e65356b18115297993a916d4af81e4f408ce8684be30f46407c8c",
  "multi-english": "c6815ce4afc0102744b86dd336533e3f3039610487a8bc51761a08582f5a97d2",
  "multi-euro": "d77af108344d317d3bbb49dc637aaac2f1110d5d5fc268223541647d43a56a00",
  "multi-libertadores": "e77f31da7a2cd0f9f229bd1f86b2c9fc67738ef466de689284b8dcbf790d80d2",
  "multi-ligamx": "7b094504daf56a53428694a85f1c38b4f4985dbfc8bbe16ab938398db5709783",
  "multi-ligue1": "ad77499eac26b6e4c246f1ae79bb58836a65c89404fc0cef355434ba86db5f30",
  "multi-mls": "1a96bddd0957b0eff2bf7364aaa63bd43f6a2a70010335981e119d5badcf5887",
  "multi-selecoes": "ed7eab5d4d45aa2ee5ce8f607c8bcd168d07974a861f3e30e289496338aaa4ff",
  "multi-seriea": "e168b4dbfa20303d69ac6b3c427ab595d76b69637fe6c27294694e29dd9aab4f",
  "multi-sudamericana": "8256456d2f0f17f9c808304d67873c55a41bab52652181e064b9be3490b23c01",
  "multi-wc2026": "3f99f24d2226c13be026da0154f23f57f2ca83d0f711f9823d2a024c427f7750",
  "multi-weekend": "cff5f9d41fb22161a4be05b1fca0df661477818ec911bf222c0e16d021fcbfa9",
  "season": "41f9989ebebc9762dccbe4f24fef576e18680df13ebb342a8348f6dd8498cfea",
  "wc": "c2bf8498617527cc5e3262e61a90a112a83cabd9cbe3dee823719cff30b73aa3"
}
