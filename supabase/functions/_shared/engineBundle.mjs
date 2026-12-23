//#region src/engine/weekendPool.ts
/** Stable ordering is shared by the browser and replay verifier. Keep original squad IDs. */
var WEEKEND_POOL_REQUIREMENTS = [
	{
		league: "brasileirao",
		isCup: true
	},
	{
		league: "brasileirao2026",
		isCup: false
	},
	{
		league: "english",
		isCup: true
	},
	{
		league: "selecoes",
		isCup: false
	},
	{
		league: "wc2026",
		isCup: false
	},
	{
		league: "champions",
		isCup: false
	},
	{
		league: "libertadores",
		isCup: false
	},
	{
		league: "euro",
		isCup: false
	},
	{
		league: "copaamerica",
		isCup: false
	},
	{
		league: "clubworldcup",
		isCup: false
	}
];
var WEEKEND_NATION_LEAGUES = new Set([
	"selecoes",
	"wc2026",
	"euro",
	"copaamerica"
]);
/**
* The parts of a Weekend draft pool, in WEEKEND_POOL_REQUIREMENTS order: everything, clubs only or
* national teams only. The rotation (src/weekendRotation.ts) draws the kind per room. Both subsets
* come from the multi-weekend replay pool, so the replay pool files do not change.
*/
function weekendPoolRequirementsFor(kind) {
	if (kind === "clubs") return WEEKEND_POOL_REQUIREMENTS.filter(({ league }) => !WEEKEND_NATION_LEAGUES.has(league));
	if (kind === "nations") return WEEKEND_POOL_REQUIREMENTS.filter(({ league }) => WEEKEND_NATION_LEAGUES.has(league));
	return WEEKEND_POOL_REQUIREMENTS;
}
function combineWeekendPools(parts) {
	const seen = /* @__PURE__ */ new Set();
	return parts.flatMap((part) => part.filter((squad) => {
		if (seen.has(squad.id)) return false;
		seen.add(squad.id);
		return true;
	}));
}
var WEEKEND_DRAFT_OPTIONS = [
	{
		draftKind: "classic",
		pool: "full"
	},
	{
		draftKind: "classic",
		pool: "clubs"
	},
	{
		draftKind: "classic",
		pool: "nations"
	},
	{
		draftKind: "live",
		pool: "full"
	}
];
var WEEKEND_FORMATS = [
	"knockout16",
	"league16",
	"groups16",
	"champions16"
];
var WEEKEND_FORMAT_ROUNDS = {
	knockout16: 4,
	league16: 15,
	groups16: 6,
	champions16: 10
};
function weekendRotationFromSettings(settings) {
	if (!settings || typeof settings !== "object") return null;
	const value = settings;
	if (value.weekendRotation !== 1) return null;
	const draft = WEEKEND_DRAFT_OPTIONS.find((option) => option.draftKind === value.draftKind && option.pool === value.pool);
	const format = WEEKEND_FORMATS.find((entry) => entry === value.format);
	return draft && format ? {
		draftKind: draft.draftKind,
		pool: draft.pool,
		format
	} : null;
}
function weekendRotationOf(room) {
	if (!room || room.competition !== "weekend" || Number(room.capacity) !== 16) return null;
	return weekendRotationFromSettings(room.settings);
}
function weekendRoomFormat(room) {
	return weekendRotationOf(room)?.format ?? null;
}
function weekendRoomPoolKind(room) {
	return weekendRotationOf(room)?.pool ?? "full";
}
//#endregion
//#region src/data/dailyDuelCalendar.ts
var DAILY_DUEL_CALENDAR = [
	{
		date: "2026-10-02",
		slot: "main",
		pool: "euro",
		mode: "euro",
		A: {
			"squadId": "2000-france",
			"playerName": "Zinedine Zidane",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2000-italy",
			"playerName": "Fabio Cannavaro",
			"pos": ["ZAG"]
		}
	},
	{
		date: "2026-10-02",
		slot: "extra",
		pool: "brasileirao",
		mode: "knockout2002",
		A: {
			"squadId": "1991-sao-paulo",
			"playerName": "Raí",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2002-santos",
			"playerName": "Robinho",
			"pos": ["CA", "PE"]
		}
	},
	{
		date: "2026-10-03",
		slot: "main",
		pool: "selecoes",
		mode: "worldcup",
		A: {
			"squadId": "2018-croatia",
			"playerName": "Luka Modrić",
			"pos": ["MEI", "VOL"]
		},
		B: {
			"squadId": "1966-england",
			"playerName": "Bobby Charlton",
			"pos": ["MEI"]
		}
	},
	{
		date: "2026-10-03",
		slot: "extra",
		pool: "euro",
		mode: "euro",
		A: {
			"squadId": "2012-spain",
			"playerName": "Andrés Iniesta",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2004-czech-republic",
			"playerName": "Pavel Nedvěd",
			"pos": ["PE"]
		}
	},
	{
		date: "2026-10-04",
		slot: "main",
		pool: "wc2026",
		mode: "worldcup",
		A: {
			"squadId": "2026-portugal",
			"playerName": "Cristiano Ronaldo",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2026-norway",
			"playerName": "Erling Haaland",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-04",
		slot: "extra",
		pool: "euro",
		mode: "euro",
		A: {
			"squadId": "2004-greece",
			"playerName": "Theodoros Zagorakis",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "1996-germany",
			"playerName": "Matthias Sammer",
			"pos": ["ZAG", "VOL"]
		}
	},
	{
		date: "2026-10-05",
		slot: "main",
		pool: "selecoes",
		mode: "worldcup",
		A: {
			"squadId": "1998-france",
			"playerName": "Zinedine Zidane",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "belgium-2018",
			"playerName": "Eden Hazard",
			"pos": ["PE", "MEI"]
		}
	},
	{
		date: "2026-10-05",
		slot: "extra",
		pool: "euro",
		mode: "euro",
		A: {
			"squadId": "2020-italy",
			"playerName": "Gianluigi Donnarumma",
			"pos": ["GOL"]
		},
		B: {
			"squadId": "2008-turkey",
			"playerName": "Nihat Kahveci",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-06",
		slot: "main",
		pool: "euro",
		mode: "euro",
		A: {
			"squadId": "2016-croatia",
			"playerName": "Luka Modrić",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2012-spain",
			"playerName": "Xavi",
			"pos": ["MEI"]
		}
	},
	{
		date: "2026-10-06",
		slot: "extra",
		pool: "wc2026",
		mode: "worldcup",
		A: {
			"squadId": "2026-england",
			"playerName": "Harry Kane",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2026-czechia",
			"playerName": "Patrik Schick",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-07",
		slot: "main",
		pool: "brasileirao",
		mode: "roundRobin",
		A: {
			"squadId": "1995-botafogo",
			"playerName": "Túlio",
			"pos": ["CA", "PD"]
		},
		B: {
			"squadId": "1997-vasco",
			"playerName": "Edmundo",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-07",
		slot: "extra",
		pool: "brasileirao2026",
		mode: "roundRobin",
		A: {
			"squadId": "2026-cruzeiro",
			"playerName": "Kaio Jorge",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2026-sao-paulo",
			"playerName": "Artur",
			"pos": ["PD"]
		}
	},
	{
		date: "2026-10-08",
		slot: "main",
		pool: "brasileirao",
		mode: "roundRobin",
		A: {
			"squadId": "2011-santos-lib",
			"playerName": "Neymar",
			"pos": ["PE", "CA"]
		},
		B: {
			"squadId": "1981-flamengo-lib",
			"playerName": "Zico",
			"pos": ["MEI"]
		}
	},
	{
		date: "2026-10-08",
		slot: "extra",
		pool: "brasileirao",
		mode: "roundRobin",
		A: {
			"squadId": "1993-palmeiras",
			"playerName": "César Sampaio",
			"pos": ["VOL"]
		},
		B: {
			"squadId": "1988-bahia",
			"playerName": "Bobô",
			"pos": ["MEI", "CA"]
		}
	},
	{
		date: "2026-10-09",
		slot: "main",
		pool: "english",
		mode: "roundRobin",
		A: {
			"squadId": "1980-west-ham",
			"playerName": "Trevor Brooking",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "1976-qpr",
			"playerName": "Stan Bowles",
			"pos": ["MEI", "CA"]
		}
	},
	{
		date: "2026-10-09",
		slot: "extra",
		pool: "selecoes",
		mode: "worldcup",
		A: {
			"squadId": "2006-france",
			"playerName": "Zinedine Zidane",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2006-italy",
			"playerName": "Marco Materazzi",
			"pos": ["ZAG"]
		}
	},
	{
		date: "2026-10-10",
		slot: "main",
		pool: "english",
		mode: "roundRobin",
		A: {
			"squadId": "2008-man-united",
			"playerName": "Cristiano Ronaldo",
			"pos": [
				"PD",
				"PE",
				"CA"
			]
		},
		B: {
			"squadId": "2019-tottenham",
			"playerName": "Harry Kane",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-10",
		slot: "extra",
		pool: "brasileirao",
		mode: "knockout2002",
		A: {
			"squadId": "1983-gremio-lib",
			"playerName": "Renato Gaúcho",
			"pos": ["PD", "CA"]
		},
		B: {
			"squadId": "1979-internacional",
			"playerName": "Falcão",
			"pos": ["MEI", "VOL"]
		}
	},
	{
		date: "2026-10-11",
		slot: "main",
		pool: "brasileirao",
		mode: "roundRobin",
		A: {
			"squadId": "2019-flamengo",
			"playerName": "Arrascaeta",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2012-fluminense",
			"playerName": "Fred",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-11",
		slot: "extra",
		pool: "brasileirao2026",
		mode: "roundRobin",
		A: {
			"squadId": "2026-palmeiras",
			"playerName": "Vitor Roque",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2026-corinthians",
			"playerName": "Yuri Alberto",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-12",
		slot: "main",
		pool: "brasileirao2026",
		mode: "roundRobin",
		A: {
			"squadId": "2026-red-bull-bragantino",
			"playerName": "Isidro Pitta",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2026-cruzeiro",
			"playerName": "Gerson",
			"pos": ["VOL", "MEI"]
		}
	},
	{
		date: "2026-10-12",
		slot: "extra",
		pool: "brasileirao",
		mode: "roundRobin",
		A: {
			"squadId": "1985-coritiba",
			"playerName": "Lela",
			"pos": ["PD"]
		},
		B: {
			"squadId": "1995-botafogo",
			"playerName": "Donizete",
			"pos": ["CA", "PE"]
		}
	},
	{
		date: "2026-10-13",
		slot: "main",
		pool: "champions",
		mode: "champions",
		A: {
			"squadId": "2016-atletico-madrid",
			"playerName": "Antoine Griezmann",
			"pos": ["CA", "MEI"]
		},
		B: {
			"squadId": "2008-man-united",
			"playerName": "Wayne Rooney",
			"pos": ["CA", "MEI"]
		}
	},
	{
		date: "2026-10-13",
		slot: "extra",
		pool: "champions",
		mode: "champions",
		A: {
			"squadId": "2000-galatasaray",
			"playerName": "Gheorghe Hagi",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "2011-barcelona",
			"playerName": "Lionel Messi",
			"pos": [
				"PD",
				"MEI",
				"CA"
			]
		}
	},
	{
		date: "2026-10-14",
		slot: "main",
		pool: "libertadores",
		mode: "libertadores",
		A: {
			"squadId": "2023-fluminense-lib",
			"playerName": "Germán Cano",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2021-palmeiras-lib",
			"playerName": "Raphael Veiga",
			"pos": ["MEI"]
		}
	},
	{
		date: "2026-10-14",
		slot: "extra",
		pool: "champions",
		mode: "champions",
		A: {
			"squadId": "2023-man-city",
			"playerName": "Erling Haaland",
			"pos": ["CA"]
		},
		B: {
			"squadId": "2025-paris-saint-germain",
			"playerName": "Ousmane Dembele",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-15",
		slot: "main",
		pool: "libertadores",
		mode: "libertadores",
		A: {
			"squadId": "2009-estudiantes-de-la-plata-lib",
			"playerName": "Juan Sebastian Veron",
			"pos": ["MEI"]
		},
		B: {
			"squadId": "1981-flamengo-lib",
			"playerName": "Zico",
			"pos": ["MEI"]
		}
	},
	{
		date: "2026-10-15",
		slot: "extra",
		pool: "champions",
		mode: "champions",
		A: {
			"squadId": "1962-benfica",
			"playerName": "Eusebio",
			"pos": ["CA", "PD"]
		},
		B: {
			"squadId": "1967-celtic",
			"playerName": "Jimmy Johnstone",
			"pos": ["PD"]
		}
	},
	{
		date: "2026-10-16",
		slot: "main",
		pool: "brasileirao2026",
		mode: "roundRobin",
		A: {
			"squadId": "2026-mirassol",
			"playerName": "Negueba",
			"pos": ["PD"]
		},
		B: {
			"squadId": "2026-internacional",
			"playerName": "Alexandro Bernabei",
			"pos": ["LE"]
		}
	},
	{
		date: "2026-10-16",
		slot: "extra",
		pool: "brasileirao",
		mode: "copadobrasil",
		A: {
			"squadId": "2008-sport-cdb",
			"playerName": "Magrão",
			"pos": ["GOL"]
		},
		B: {
			"squadId": "2018-fortaleza-b",
			"playerName": "Gustavo",
			"pos": ["CA"]
		}
	},
	{
		date: "2026-10-17",
		slot: "main",
		pool: "brasileirao2026",
		mode: "roundRobin",
		A: {
			"squadId": "2026-sao-paulo",
			"playerName": "Ferreirinha",
			"pos": ["PE"]
		},
		B: {
			"squadId": "2026-vasco-da-gama",
			"playerName": "Léo Jardim",
			"pos": ["GOL"]
		}
	},
	{
		date: "2026-10-17",
		slot: "extra",
		pool: "english",
		mode: "roundRobin",
		A: {
			"squadId": "1996-newcastle",
			"playerName": "Les Ferdinand",
			"pos": ["CA"]
		},
		B: {
			"squadId": "1982-aston-villa",
			"playerName": "Peter Withe",
			"pos": ["CA"]
		}
	}
];
//#endregion
//#region src/engine/formations.ts
var s = (pos, label) => ({
	pos,
	label: label ?? pos
});
var FORMATIONS = [
	{
		id: "4-3-3",
		name: "4-3-3",
		slots: [
			s("GOL"),
			s("LD"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("LE"),
			s("VOL"),
			s("MEI", "MEI 1"),
			s("MEI", "MEI 2"),
			s("PD"),
			s("CA"),
			s("PE")
		]
	},
	{
		id: "4-4-2",
		name: "4-4-2",
		slots: [
			s("GOL"),
			s("LD"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("LE"),
			s("VOL", "VOL 1"),
			s("VOL", "VOL 2"),
			s("MEI", "MEI 1"),
			s("MEI", "MEI 2"),
			s("CA", "CA 1"),
			s("CA", "CA 2")
		]
	},
	{
		id: "4-2-3-1",
		name: "4-2-3-1",
		slots: [
			s("GOL"),
			s("LD"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("LE"),
			s("VOL", "VOL 1"),
			s("VOL", "VOL 2"),
			s("PD"),
			s("MEI"),
			s("PE"),
			s("CA")
		]
	},
	{
		id: "3-5-2",
		name: "3-5-2",
		slots: [
			s("GOL"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("ZAG", "ZAG 3"),
			s("LD", "ALA D"),
			s("VOL", "VOL 1"),
			s("VOL", "VOL 2"),
			s("MEI"),
			s("LE", "ALA E"),
			s("CA", "CA 1"),
			s("CA", "CA 2")
		]
	},
	{
		id: "4-2-4",
		name: "4-2-4 (raiz)",
		slots: [
			s("GOL"),
			s("LD"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("LE"),
			s("VOL"),
			s("MEI"),
			s("PD"),
			s("CA", "CA 1"),
			s("CA", "CA 2"),
			s("PE")
		]
	},
	{
		id: "4-3-2-1",
		name: "4-3-2-1",
		slots: [
			s("GOL"),
			s("LD"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("LE"),
			s("VOL", "VOL 1"),
			s("VOL", "VOL 2"),
			s("MEI", "MEI 1"),
			s("MEI", "MEI 2"),
			s("MEI", "MEI 3"),
			s("CA")
		]
	},
	{
		id: "5-3-2",
		name: "5-3-2",
		slots: [
			s("GOL"),
			s("LD", "ALA D"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("ZAG", "ZAG 3"),
			s("LE", "ALA E"),
			s("VOL"),
			s("MEI", "MEI 1"),
			s("MEI", "MEI 2"),
			s("CA", "CA 1"),
			s("CA", "CA 2")
		]
	},
	{
		id: "5-4-1",
		name: "5-4-1",
		slots: [
			s("GOL"),
			s("LD", "ALA D"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("ZAG", "ZAG 3"),
			s("LE", "ALA E"),
			s("VOL", "VOL 1"),
			s("VOL", "VOL 2"),
			s("MEI", "MEI 1"),
			s("MEI", "MEI 2"),
			s("CA")
		]
	},
	{
		id: "3-4-3",
		name: "3-4-3",
		slots: [
			s("GOL"),
			s("ZAG", "ZAG 1"),
			s("ZAG", "ZAG 2"),
			s("ZAG", "ZAG 3"),
			s("LD", "ALA D"),
			s("VOL"),
			s("MEI"),
			s("LE", "ALA E"),
			s("PD"),
			s("CA"),
			s("PE")
		]
	}
];
/**
* The same line-up with the players of each position in the order of `rankOf` (lowest first), ties in
* slot order. The positions of the slots do not change.
*/
function orderWithinPositions(xi, rankOf) {
	const queue = xi.map((entry, slot) => ({
		entry,
		rank: rankOf(entry, slot)
	})).sort((a, b) => a.rank - b.rank);
	return xi.map(({ pos }) => queue.splice(queue.findIndex(({ entry }) => entry.pos === pos), 1)[0].entry);
}
var SECTOR = {
	GOL: "def",
	LD: "def",
	ZAG: "def",
	LE: "def",
	VOL: "mid",
	MEI: "mid",
	PD: "atk",
	PE: "atk",
	CA: "atk"
};
//#endregion
//#region src/engine/rng.ts
function mulberry32(seed) {
	let a = seed >>> 0;
	const rng = () => {
		a |= 0;
		a = a + 1831565813 | 0;
		let t = Math.imul(a ^ a >>> 15, 1 | a);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
	rng.state = () => a >>> 0;
	return rng;
}
function randomSeed() {
	return crypto.getRandomValues(new Uint32Array(1))[0];
}
function shuffle(arr, rng) {
	const a = [...arr];
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}
function poisson(lambda, rng) {
	const L = Math.exp(-lambda);
	let k = 0;
	let p = 1;
	do {
		k++;
		p *= rng();
	} while (p > L);
	return k - 1;
}
//#endregion
//#region src/data/dailyDuels.ts
var DAILY_DUEL_SCHEDULE = [
	{
		date: "2026-07-17",
		pool: "wc2026",
		A: {
			squadId: "2026-argentina",
			playerName: "Emiliano Martínez",
			flag: "🇦🇷",
			pos: ["GOL"]
		},
		B: {
			squadId: "2026-spain",
			playerName: "Unai Simón",
			flag: "🇪🇸",
			pos: ["GOL"]
		}
	},
	{
		date: "2026-07-18",
		pool: "wc2026",
		A: {
			squadId: "2026-argentina",
			playerName: "Enzo Fernández",
			flag: "🇦🇷",
			pos: ["VOL", "MEI"]
		},
		B: {
			squadId: "2026-spain",
			playerName: "Rodri",
			flag: "🇪🇸",
			pos: ["VOL"]
		}
	},
	{
		date: "2026-07-19",
		pool: "wc2026",
		A: {
			squadId: "2026-argentina",
			playerName: "Lionel Messi",
			flag: "🇦🇷",
			pos: ["MEI", "PD"]
		},
		B: {
			squadId: "2026-spain",
			playerName: "Lamine Yamal",
			flag: "🇪🇸",
			pos: ["PD"]
		}
	},
	{
		date: "2026-07-21",
		pool: "selecoes",
		A: {
			squadId: "1986-argentina",
			playerName: "Diego Maradona",
			flag: "🇦🇷",
			pos: ["MEI", "CA"]
		},
		B: {
			squadId: "1970-brazil",
			playerName: "Pelé",
			flag: "🇧🇷",
			pos: ["MEI", "CA"]
		}
	},
	{
		date: "2026-07-22",
		pool: "libertadores",
		A: {
			squadId: "2005-sao-paulo-lib",
			playerName: "Amoroso",
			pos: ["CA"]
		},
		B: {
			squadId: "2005-athletico-pr-lib-vice",
			playerName: "Aloísio Chulapa",
			pos: ["CA"]
		},
		equalizedOverall: 86
	},
	{
		date: "2026-07-30",
		pool: "euro",
		A: {
			squadId: "2004-greece",
			playerName: "Theodoros Zagorakis",
			pos: ["MEI"]
		},
		B: {
			squadId: "1992-denmark",
			playerName: "Henrik Larsen",
			pos: ["MEI"]
		}
	},
	{
		date: "2026-08-04",
		pool: "brasileirao",
		A: {
			squadId: "1999-juventude",
			playerName: "Capone",
			overall: 82,
			pos: ["ZAG"]
		},
		B: {
			squadId: "1999-atletico-mg-vice",
			playerName: "Marques",
			overall: 86,
			pos: ["PE", "CA"]
		}
	},
	{
		date: "2026-08-06",
		pool: "brasileirao",
		A: {
			squadId: "2005-internacional-vice",
			playerName: "Tinga",
			pos: [
				"MEI",
				"VOL",
				"LE"
			]
		},
		B: {
			squadId: "2005-corinthians",
			playerName: "Fábio Costa",
			pos: ["GOL"]
		},
		equalizedOverall: 84
	},
	{
		date: "2026-08-07",
		pool: "english",
		A: {
			squadId: "2023-man-city",
			playerName: "Kevin De Bruyne",
			pos: ["MEI"]
		},
		B: {
			squadId: "2023-arsenal",
			playerName: "Martin Odegaard",
			pos: ["MEI"]
		},
		equalizedOverall: 88
	},
	{
		date: "2026-08-08",
		pool: "champions",
		A: {
			squadId: "1994-milan",
			playerName: "Paolo Maldini",
			pos: ["LE", "ZAG"]
		},
		B: {
			squadId: "1994-barcelona",
			playerName: "Ronald Koeman",
			pos: ["ZAG", "VOL"]
		},
		equalizedOverall: 90
	},
	{
		date: "2026-08-09",
		pool: "euro",
		A: {
			squadId: "1996-germany",
			playerName: "Oliver Bierhoff",
			pos: ["CA"]
		},
		B: {
			squadId: "1996-czech-republic",
			playerName: "Patrik Berger",
			pos: ["PD", "PE"]
		},
		equalizedOverall: 76
	},
	{
		date: "2026-08-12",
		pool: "brasileirao2026",
		A: {
			squadId: "2026-cruzeiro",
			playerName: "Kaio Jorge",
			pos: ["CA"]
		},
		B: {
			squadId: "2026-flamengo",
			playerName: "Pedro",
			pos: ["CA"]
		}
	},
	{
		date: "2026-08-13",
		pool: "libertadores",
		A: {
			squadId: "1998-vasco-lib",
			playerName: "Juninho Pernambucano",
			pos: ["MEI"]
		},
		B: {
			squadId: "2002-olimpia-lib",
			playerName: "Sergio Orteman",
			pos: ["MEI"]
		},
		equalizedOverall: 85
	},
	{
		date: "2026-08-16",
		pool: "brasileirao",
		A: {
			squadId: "2012-corinthians-lib",
			playerName: "Cássio",
			pos: ["GOL"]
		},
		B: {
			squadId: "2003-cruzeiro",
			playerName: "Alex",
			pos: ["MEI"]
		},
		equalizedOverall: 90
	},
	{
		date: "2026-08-20",
		pool: "libertadores",
		A: {
			squadId: "2024-botafogo",
			playerName: "Luiz Henrique",
			pos: ["PD"]
		},
		B: {
			squadId: "2003-cienciano-lib",
			playerName: "Óscar Ibáñez",
			pos: ["GOL"]
		},
		equalizedOverall: 84
	},
	{
		date: "2026-08-23",
		pool: "brasileirao",
		A: {
			squadId: "1993-vitoria-vice",
			playerName: "Dida",
			pos: ["GOL"]
		},
		B: {
			squadId: "1988-bahia",
			playerName: "Bobô",
			pos: ["MEI", "CA"]
		},
		equalizedOverall: 82
	}
];
var DAILY_DUEL_EXTRA_SCHEDULE = [
	{
		date: "2026-07-18",
		pool: "wc2026",
		A: {
			squadId: "2026-england",
			playerName: "Jude Bellingham",
			flag: "🇬🇧",
			pos: ["MEI"]
		},
		B: {
			squadId: "2026-france",
			playerName: "Kylian Mbappé",
			flag: "🇫🇷",
			pos: ["CA", "PE"]
		}
	},
	{
		date: "2026-07-19",
		pool: "champions",
		A: {
			squadId: "2011-barcelona",
			playerName: "Lionel Messi",
			flag: "🇦🇷",
			pos: [
				"PD",
				"MEI",
				"CA"
			]
		},
		B: {
			squadId: "2017-real-madrid",
			playerName: "Cristiano Ronaldo",
			flag: "🇵🇹",
			pos: [
				"PD",
				"PE",
				"CA"
			]
		},
		equalizedOverall: 96
	},
	{
		date: "2026-07-21",
		pool: "brasileirao",
		A: {
			squadId: "2016-santos-vice",
			playerName: "Gabigol",
			pos: ["CA", "PD"]
		},
		B: {
			squadId: "2022-flamengo-lib",
			playerName: "Pedro",
			pos: ["CA"]
		}
	},
	{
		date: "2026-07-31",
		pool: "euro",
		A: {
			squadId: "2004-greece",
			playerName: "Angelos Charisteas",
			pos: ["CA"]
		},
		B: {
			squadId: "1992-denmark",
			playerName: "Brian Laudrup",
			pos: ["PE"]
		}
	},
	{
		date: "2026-08-01",
		pool: "euro",
		A: {
			squadId: "2004-greece",
			playerName: "Antonios Nikopolidis",
			pos: ["GOL"]
		},
		B: {
			squadId: "1992-denmark",
			playerName: "Peter Schmeichel",
			pos: ["GOL"]
		},
		equalizedOverall: 85
	},
	{
		date: "2026-08-05",
		pool: "wc2026",
		A: {
			squadId: "2026-mexico",
			playerName: "Edson Alvarez",
			pos: ["VOL"]
		},
		B: {
			squadId: "2026-canada",
			playerName: "Alphonso Davies",
			pos: ["LE", "PE"]
		},
		equalizedOverall: 81.5
	},
	{
		date: "2026-08-06",
		pool: "brasileirao",
		A: {
			squadId: "2005-corinthians",
			playerName: "Tevez",
			pos: ["CA", "PD"]
		},
		B: {
			squadId: "2005-internacional-vice",
			playerName: "Fernandão",
			pos: ["CA"]
		},
		equalizedOverall: 88
	},
	{
		date: "2026-08-07",
		pool: "brasileirao2026",
		A: {
			squadId: "2026-gremio",
			playerName: "Arthur Melo",
			pos: ["VOL"]
		},
		B: {
			squadId: "2026-internacional",
			playerName: "Alan Patrick",
			pos: ["MEI"]
		},
		equalizedOverall: 75
	},
	{
		date: "2026-08-08",
		pool: "brasileirao",
		A: {
			squadId: "1995-botafogo",
			playerName: "Túlio",
			pos: ["CA", "PD"]
		},
		B: {
			squadId: "1984-fluminense",
			playerName: "Romerito",
			pos: ["MEI", "PD"]
		}
	},
	{
		date: "2026-08-12",
		pool: "brasileirao",
		A: {
			squadId: "2014-cruzeiro",
			playerName: "Everton Ribeiro",
			pos: ["MEI", "PD"]
		},
		B: {
			squadId: "2022-flamengo-lib",
			playerName: "Everton Ribeiro",
			pos: ["MEI", "PD"]
		},
		equalizedOverall: 86
	},
	{
		date: "2026-08-15",
		pool: "brasileirao",
		A: {
			squadId: "2012-fluminense",
			playerName: "Fred",
			pos: ["CA"]
		},
		B: {
			squadId: "2016-palmeiras",
			playerName: "Gabriel Jesus",
			pos: ["CA", "PE"]
		}
	},
	{
		date: "2026-08-16",
		pool: "english",
		A: {
			squadId: "2004-arsenal",
			playerName: "Thierry Henry",
			pos: ["CA", "PE"]
		},
		B: {
			squadId: "2023-man-city",
			playerName: "Erling Haaland",
			pos: ["CA"]
		},
		equalizedOverall: 91
	},
	{
		date: "2026-08-19",
		pool: "libertadores",
		A: {
			squadId: "1981-flamengo-lib",
			playerName: "Zico",
			pos: ["MEI"]
		},
		B: {
			squadId: "1997-cruzeiro-lib",
			playerName: "Marcelo Ramos",
			pos: ["CA"]
		},
		equalizedOverall: 88
	},
	{
		date: "2026-08-21",
		pool: "english",
		A: {
			squadId: "2024-arsenal",
			playerName: "Bukayo Saka",
			pos: ["PD", "PE"]
		},
		B: {
			squadId: "1987-coventry",
			playerName: "Cyrille Regis",
			pos: ["CA"]
		},
		equalizedOverall: 84
	},
	{
		date: "2026-08-22",
		pool: "champions",
		A: {
			squadId: "2013-borussia-dortmund",
			playerName: "Robert Lewandowski",
			pos: ["CA"]
		},
		B: {
			squadId: "2013-bayern-munich",
			playerName: "Arjen Robben",
			pos: ["PD", "PE"]
		},
		equalizedOverall: 90
	},
	{
		date: "2026-08-23",
		pool: "english",
		A: {
			squadId: "1996-newcastle",
			playerName: "Les Ferdinand",
			pos: ["CA"]
		},
		B: {
			squadId: "2020-liverpool",
			playerName: "Mohamed Salah",
			pos: ["PD"]
		},
		equalizedOverall: 85
	},
	{
		date: "2026-08-24",
		pool: "english",
		A: {
			squadId: "2010-fulham",
			playerName: "Bobby Zamora",
			pos: ["CA"]
		},
		B: {
			squadId: "2005-chelsea",
			playerName: "Frank Lampard",
			pos: ["MEI"]
		},
		equalizedOverall: 86
	}
];
var DAILY_DUEL_RIVALRIES = {
	brasileirao: [
		{
			A: "2025-flamengo",
			B: "2025-palmeiras-vice"
		},
		{
			A: "1992-flamengo",
			B: "1997-vasco"
		},
		{
			A: "1993-palmeiras",
			B: "1990-corinthians"
		},
		{
			A: "1983-gremio-lib",
			B: "1976-internacional"
		}
	],
	brasileirao2026: [
		{
			A: "2026-flamengo",
			B: "2026-palmeiras"
		},
		{
			A: "2026-corinthians",
			B: "2026-sao-paulo"
		},
		{
			A: "2026-gremio",
			B: "2026-internacional"
		},
		{
			A: "2026-atletico-mg",
			B: "2026-cruzeiro"
		}
	],
	english: [
		{
			A: "2024-man-city",
			B: "2024-man-united"
		},
		{
			A: "2019-liverpool",
			B: "2019-man-city"
		},
		{
			A: "2024-arsenal",
			B: "2024-man-city"
		},
		{
			A: "2019-arsenal",
			B: "2019-tottenham"
		}
	],
	selecoes: [
		{
			A: "1970-brazil",
			B: "1986-argentina"
		},
		{
			A: "2010-spain",
			B: "2006-france"
		},
		{
			A: "1966-england",
			B: "1990-west-germany"
		},
		{
			A: "1974-netherlands",
			B: "1974-west-germany"
		}
	],
	wc2026: [
		{
			A: "2026-brazil",
			B: "2026-argentina"
		},
		{
			A: "2026-portugal",
			B: "2026-spain"
		},
		{
			A: "2026-germany",
			B: "2026-netherlands"
		},
		{
			A: "2026-england",
			B: "2026-scotland"
		}
	],
	euro: [],
	copaamerica: [],
	clubworldcup: [],
	bundesliga: [],
	seriea: [],
	ligue1: [],
	mls: [],
	ligamx: [],
	argentina: [],
	sudamericana: [],
	libertadores: [
		{
			A: "2007-boca-juniors-lib",
			B: "2018-river-plate-lib"
		},
		{
			A: "1960-penarol-lib",
			B: "1988-nacional-lib"
		},
		{
			A: "1964-independiente-lib",
			B: "1967-racing-club-lib"
		},
		{
			A: "1991-colo-colo-lib",
			B: "2011-universidad-de-chile-lib"
		}
	],
	champions: [
		{
			A: "2011-barcelona",
			B: "2017-real-madrid"
		},
		{
			A: "2013-bayern-munich",
			B: "2013-borussia-dortmund"
		},
		{
			A: "2008-man-united",
			B: "2008-chelsea"
		},
		{
			A: "2005-milan",
			B: "2005-liverpool"
		}
	]
};
var DAILY_DUEL_RIVALRIES_V2 = {
	brasileirao: [
		{
			A: "2025-flamengo",
			B: "2025-palmeiras-vice"
		},
		{
			A: "1992-flamengo",
			B: "1997-vasco"
		},
		{
			A: "1993-palmeiras",
			B: "1990-corinthians"
		},
		{
			A: "1983-gremio-lib",
			B: "1976-internacional"
		},
		{
			A: "1984-fluminense",
			B: "1984-vasco-vice"
		},
		{
			A: "2002-santos",
			B: "2002-corinthians-vice"
		},
		{
			A: "2010-fluminense",
			B: "2010-cruzeiro-vice"
		},
		{
			A: "2015-corinthians",
			B: "2015-atletico-mg-vice"
		},
		{
			A: "2019-flamengo",
			B: "2019-santos-vice"
		},
		{
			A: "2024-botafogo",
			B: "2024-palmeiras-vice"
		},
		{
			A: "1971-atletico-mg",
			B: "1971-sao-paulo-vice"
		},
		{
			A: "1972-palmeiras",
			B: "1972-botafogo-vice"
		},
		{
			A: "1973-palmeiras",
			B: "1973-sao-paulo-vice"
		},
		{
			A: "1974-vasco",
			B: "1974-cruzeiro-vice"
		},
		{
			A: "1975-internacional",
			B: "1975-cruzeiro-vice"
		},
		{
			A: "1976-internacional",
			B: "1976-corinthians-vice"
		},
		{
			A: "1977-sao-paulo",
			B: "1977-atletico-mg-vice"
		},
		{
			A: "1978-guarani",
			B: "1978-palmeiras-vice"
		},
		{
			A: "1979-internacional",
			B: "1979-vasco-vice"
		},
		{
			A: "1980-flamengo",
			B: "1980-atletico-mg-vice"
		},
		{
			A: "1981-gremio",
			B: "1981-sao-paulo-vice"
		},
		{
			A: "1982-flamengo",
			B: "1982-gremio-vice"
		},
		{
			A: "1983-flamengo",
			B: "1983-santos-vice"
		},
		{
			A: "1985-coritiba",
			B: "1985-bangu-vice"
		},
		{
			A: "1986-sao-paulo",
			B: "1986-guarani-vice"
		},
		{
			A: "1988-bahia",
			B: "1988-internacional-vice"
		},
		{
			A: "1989-vasco",
			B: "1989-sao-paulo-vice"
		},
		{
			A: "1991-sao-paulo",
			B: "1991-bragantino-vice"
		},
		{
			A: "1994-palmeiras",
			B: "1994-corinthians-vice"
		},
		{
			A: "1996-gremio",
			B: "1996-portuguesa-vice"
		}
	],
	brasileirao2026: [
		{
			A: "2026-flamengo",
			B: "2026-palmeiras"
		},
		{
			A: "2026-corinthians",
			B: "2026-sao-paulo"
		},
		{
			A: "2026-gremio",
			B: "2026-internacional"
		},
		{
			A: "2026-atletico-mg",
			B: "2026-cruzeiro"
		},
		{
			A: "2026-flamengo",
			B: "2026-fluminense"
		},
		{
			A: "2026-corinthians",
			B: "2026-palmeiras"
		},
		{
			A: "2026-santos",
			B: "2026-sao-paulo"
		},
		{
			A: "2026-vasco-da-gama",
			B: "2026-botafogo"
		},
		{
			A: "2026-bahia",
			B: "2026-vitoria"
		},
		{
			A: "2026-athletico-pr",
			B: "2026-coritiba"
		},
		{
			A: "2026-flamengo",
			B: "2026-vasco-da-gama"
		},
		{
			A: "2026-flamengo",
			B: "2026-botafogo"
		},
		{
			A: "2026-fluminense",
			B: "2026-vasco-da-gama"
		},
		{
			A: "2026-fluminense",
			B: "2026-botafogo"
		},
		{
			A: "2026-santos",
			B: "2026-corinthians"
		},
		{
			A: "2026-santos",
			B: "2026-palmeiras"
		},
		{
			A: "2026-sao-paulo",
			B: "2026-palmeiras"
		},
		{
			A: "2026-atletico-mg",
			B: "2026-flamengo"
		},
		{
			A: "2026-cruzeiro",
			B: "2026-flamengo"
		},
		{
			A: "2026-botafogo",
			B: "2026-palmeiras"
		},
		{
			A: "2026-gremio",
			B: "2026-corinthians"
		},
		{
			A: "2026-internacional",
			B: "2026-corinthians"
		},
		{
			A: "2026-vasco-da-gama",
			B: "2026-corinthians"
		},
		{
			A: "2026-corinthians",
			B: "2026-flamengo"
		},
		{
			A: "2026-palmeiras",
			B: "2026-cruzeiro"
		},
		{
			A: "2026-sao-paulo",
			B: "2026-cruzeiro"
		},
		{
			A: "2026-gremio",
			B: "2026-flamengo"
		},
		{
			A: "2026-internacional",
			B: "2026-flamengo"
		},
		{
			A: "2026-vasco-da-gama",
			B: "2026-palmeiras"
		},
		{
			A: "2026-athletico-pr",
			B: "2026-flamengo"
		}
	],
	english: [
		{
			A: "2024-man-city",
			B: "2024-man-united"
		},
		{
			A: "2019-liverpool",
			B: "2019-man-city"
		},
		{
			A: "2024-arsenal",
			B: "2024-man-city"
		},
		{
			A: "2019-arsenal",
			B: "2019-tottenham"
		},
		{
			A: "2004-arsenal",
			B: "2004-chelsea"
		},
		{
			A: "2008-man-united",
			B: "2008-chelsea"
		},
		{
			A: "1999-man-united",
			B: "1999-arsenal"
		},
		{
			A: "1989-arsenal",
			B: "1989-liverpool"
		},
		{
			A: "2016-leicester",
			B: "2016-arsenal"
		},
		{
			A: "1995-blackburn",
			B: "1995-man-united"
		},
		{
			A: "2023-man-city",
			B: "2023-arsenal"
		},
		{
			A: "2022-man-city",
			B: "2022-liverpool"
		},
		{
			A: "2021-chelsea",
			B: "2021-man-city"
		},
		{
			A: "2020-liverpool",
			B: "2020-man-city"
		},
		{
			A: "2019-liverpool",
			B: "2019-tottenham"
		},
		{
			A: "2018-man-city",
			B: "2018-man-united"
		},
		{
			A: "2017-chelsea",
			B: "2017-tottenham"
		},
		{
			A: "2014-man-city",
			B: "2014-liverpool"
		},
		{
			A: "2013-man-united",
			B: "2013-man-city"
		},
		{
			A: "2012-man-city",
			B: "2012-man-united"
		},
		{
			A: "2010-chelsea",
			B: "2010-man-united"
		},
		{
			A: "2009-man-united",
			B: "2009-liverpool"
		},
		{
			A: "2007-man-united",
			B: "2007-chelsea"
		},
		{
			A: "2006-chelsea",
			B: "2006-man-united"
		},
		{
			A: "2005-liverpool",
			B: "2005-chelsea"
		},
		{
			A: "2004-arsenal",
			B: "2004-man-united"
		},
		{
			A: "2003-man-united",
			B: "2003-arsenal"
		},
		{
			A: "2002-arsenal",
			B: "2002-liverpool"
		},
		{
			A: "1998-arsenal",
			B: "1998-man-united"
		},
		{
			A: "1996-man-united",
			B: "1996-newcastle"
		}
	],
	selecoes: [
		{
			A: "1970-brazil",
			B: "1986-argentina"
		},
		{
			A: "2010-spain",
			B: "2006-france"
		},
		{
			A: "1966-england",
			B: "1990-west-germany"
		},
		{
			A: "1974-netherlands",
			B: "1974-west-germany"
		},
		{
			A: "1950-uruguay",
			B: "1950-brazil"
		},
		{
			A: "1954-west-germany",
			B: "1954-hungary"
		},
		{
			A: "1982-italy",
			B: "1982-brazil"
		},
		{
			A: "1994-brazil",
			B: "1994-italy"
		},
		{
			A: "1998-france",
			B: "1998-brazil"
		},
		{
			A: "2022-argentina",
			B: "2022-france"
		},
		{
			A: "1930-uruguay",
			B: "1930-argentina"
		},
		{
			A: "1934-italy",
			B: "1934-czechoslovakia"
		},
		{
			A: "1938-italy",
			B: "1938-hungary"
		},
		{
			A: "1958-brazil",
			B: "1958-sweden"
		},
		{
			A: "1962-brazil",
			B: "1962-czechoslovakia"
		},
		{
			A: "1966-england",
			B: "1966-west-germany"
		},
		{
			A: "1970-brazil",
			B: "1970-italy"
		},
		{
			A: "1978-argentina",
			B: "1978-netherlands"
		},
		{
			A: "1986-argentina",
			B: "1986-west-germany"
		},
		{
			A: "1990-west-germany",
			B: "1990-argentina"
		},
		{
			A: "2002-brazil",
			B: "2002-germany"
		},
		{
			A: "2006-italy",
			B: "2006-france"
		},
		{
			A: "2010-spain",
			B: "2010-netherlands"
		},
		{
			A: "2014-germany",
			B: "2014-argentina"
		},
		{
			A: "2018-france",
			B: "2018-croatia"
		},
		{
			A: "1966-portugal",
			B: "north-korea-1966"
		},
		{
			A: "1970-brazil",
			B: "1970-england"
		},
		{
			A: "1990-argentina",
			B: "italy-1990"
		},
		{
			A: "uruguay-2010",
			B: "ghana-2010"
		},
		{
			A: "2022-argentina",
			B: "saudi-arabia-2022"
		}
	],
	wc2026: [
		{
			A: "2026-brazil",
			B: "2026-argentina"
		},
		{
			A: "2026-portugal",
			B: "2026-spain"
		},
		{
			A: "2026-germany",
			B: "2026-netherlands"
		},
		{
			A: "2026-england",
			B: "2026-scotland"
		},
		{
			A: "2026-argentina",
			B: "2026-uruguay"
		},
		{
			A: "2026-brazil",
			B: "2026-colombia"
		},
		{
			A: "2026-england",
			B: "2026-france"
		},
		{
			A: "2026-mexico",
			B: "2026-united-states"
		},
		{
			A: "2026-japan",
			B: "2026-south-korea"
		},
		{
			A: "2026-morocco",
			B: "2026-spain"
		},
		{
			A: "2026-argentina",
			B: "2026-france"
		},
		{
			A: "2026-brazil",
			B: "2026-france"
		},
		{
			A: "2026-brazil",
			B: "2026-germany"
		},
		{
			A: "2026-brazil",
			B: "2026-uruguay"
		},
		{
			A: "2026-argentina",
			B: "2026-colombia"
		},
		{
			A: "2026-uruguay",
			B: "2026-colombia"
		},
		{
			A: "2026-france",
			B: "2026-germany"
		},
		{
			A: "2026-france",
			B: "2026-spain"
		},
		{
			A: "2026-france",
			B: "2026-portugal"
		},
		{
			A: "2026-germany",
			B: "2026-england"
		},
		{
			A: "2026-germany",
			B: "2026-spain"
		},
		{
			A: "2026-england",
			B: "2026-portugal"
		},
		{
			A: "2026-belgium",
			B: "2026-netherlands"
		},
		{
			A: "2026-croatia",
			B: "2026-france"
		},
		{
			A: "2026-canada",
			B: "2026-united-states"
		},
		{
			A: "2026-mexico",
			B: "2026-canada"
		},
		{
			A: "2026-japan",
			B: "2026-australia"
		},
		{
			A: "2026-south-korea",
			B: "2026-australia"
		},
		{
			A: "2026-iran",
			B: "2026-iraq"
		},
		{
			A: "2026-sweden",
			B: "2026-norway"
		}
	],
	euro: [
		{
			A: "2004-greece",
			B: "1992-denmark"
		},
		{
			A: "1988-netherlands",
			B: "1988-soviet-union"
		},
		{
			A: "2000-france",
			B: "2000-italy"
		},
		{
			A: "2008-spain",
			B: "2008-germany"
		},
		{
			A: "2012-spain",
			B: "2012-italy"
		},
		{
			A: "1996-germany",
			B: "1996-czech-republic"
		},
		{
			A: "2020-italy",
			B: "2020-england"
		},
		{
			A: "2024-spain",
			B: "2024-england"
		},
		{
			A: "1984-france",
			B: "1984-spain"
		},
		{
			A: "1976-czechoslovakia",
			B: "1976-west-germany"
		},
		{
			A: "1960-soviet-union",
			B: "1960-yugoslavia"
		},
		{
			A: "1964-spain",
			B: "1964-soviet-union"
		},
		{
			A: "1968-italy",
			B: "1968-yugoslavia"
		},
		{
			A: "1972-west-germany",
			B: "1972-soviet-union"
		},
		{
			A: "1980-west-germany",
			B: "1980-belgium"
		},
		{
			A: "1992-denmark",
			B: "1992-germany"
		},
		{
			A: "2004-greece",
			B: "2004-portugal"
		},
		{
			A: "2016-portugal",
			B: "2016-france"
		},
		{
			A: "1976-netherlands",
			B: "1976-czechoslovakia"
		},
		{
			A: "1984-france",
			B: "1984-portugal"
		},
		{
			A: "1988-west-germany",
			B: "1988-netherlands"
		},
		{
			A: "1996-england",
			B: "1996-germany"
		},
		{
			A: "2000-portugal",
			B: "2000-france"
		},
		{
			A: "2004-portugal",
			B: "2004-england"
		},
		{
			A: "2008-turkey",
			B: "2008-germany"
		},
		{
			A: "2012-germany",
			B: "2012-italy"
		},
		{
			A: "2016-wales",
			B: "2016-belgium"
		},
		{
			A: "2020-spain",
			B: "2020-italy"
		},
		{
			A: "2024-germany",
			B: "2024-spain"
		},
		{
			A: "2024-france",
			B: "2024-spain"
		}
	],
	copaamerica: [],
	clubworldcup: [],
	bundesliga: [],
	seriea: [],
	ligue1: [],
	mls: [],
	ligamx: [],
	argentina: [],
	sudamericana: [],
	libertadores: [
		{
			A: "2007-boca-juniors-lib",
			B: "2018-river-plate-lib"
		},
		{
			A: "1960-penarol-lib",
			B: "1988-nacional-lib"
		},
		{
			A: "1964-independiente-lib",
			B: "1967-racing-club-lib"
		},
		{
			A: "1991-colo-colo-lib",
			B: "2011-universidad-de-chile-lib"
		},
		{
			A: "2018-boca-juniors-lib",
			B: "2018-river-plate-lib"
		},
		{
			A: "1966-penarol-lib",
			B: "1966-river-plate-lib"
		},
		{
			A: "1971-nacional-lib",
			B: "1971-estudiantes-de-la-plata-lib"
		},
		{
			A: "1986-river-plate-lib",
			B: "1986-america-de-cali-lib"
		},
		{
			A: "2004-once-caldas-lib",
			B: "2004-boca-juniors-lib"
		},
		{
			A: "2016-atletico-nacional-lib",
			B: "2016-independiente-del-valle-lib"
		},
		{
			A: "1960-penarol-lib",
			B: "1960-olimpia-lib"
		},
		{
			A: "1964-independiente-lib",
			B: "1964-nacional-lib"
		},
		{
			A: "1972-independiente-lib",
			B: "1972-universitario-de-deportes-lib"
		},
		{
			A: "1975-independiente-lib",
			B: "1975-union-espanola-lib"
		},
		{
			A: "1978-boca-juniors-lib",
			B: "1978-deportivo-cali-lib"
		},
		{
			A: "1979-olimpia-lib",
			B: "1979-boca-juniors-lib"
		},
		{
			A: "1981-flamengo-lib",
			B: "1981-cobreloa-lib"
		},
		{
			A: "1985-argentinos-juniors-lib",
			B: "1985-america-de-cali-lib"
		},
		{
			A: "1987-penarol-lib",
			B: "1987-america-de-cali-lib"
		},
		{
			A: "1988-nacional-lib",
			B: "1988-newell-s-old-boys-lib"
		},
		{
			A: "1993-sao-paulo-lib",
			B: "1993-universidad-catolica-lib"
		},
		{
			A: "1994-velez-sarsfield-lib",
			B: "1993-sao-paulo-lib"
		},
		{
			A: "1999-palmeiras-lib",
			B: "1999-deportivo-cali-lib"
		},
		{
			A: "2009-estudiantes-de-la-plata-lib",
			B: "2010-cruzeiro-vice"
		},
		{
			A: "2011-santos-lib",
			B: "2011-penarol-lib"
		},
		{
			A: "2012-corinthians-lib",
			B: "2012-boca-juniors-lib"
		},
		{
			A: "2014-san-lorenzo-lib",
			B: "2014-nacional-par-lib"
		},
		{
			A: "2021-palmeiras-lib",
			B: "2021-flamengo-vice"
		},
		{
			A: "2023-fluminense-lib",
			B: "2023-boca-juniors-lib"
		},
		{
			A: "2019-flamengo",
			B: "2018-river-plate-lib"
		}
	],
	champions: [
		{
			A: "2011-barcelona",
			B: "2017-real-madrid"
		},
		{
			A: "2013-bayern-munich",
			B: "2013-borussia-dortmund"
		},
		{
			A: "2008-man-united",
			B: "2008-chelsea"
		},
		{
			A: "2005-milan",
			B: "2005-liverpool"
		},
		{
			A: "1999-man-united",
			B: "1999-bayern-munich"
		},
		{
			A: "2006-barcelona",
			B: "2006-arsenal"
		},
		{
			A: "2010-inter-milan",
			B: "2010-bayern-munich"
		},
		{
			A: "2012-chelsea",
			B: "2012-bayern-munich"
		},
		{
			A: "2014-real-madrid",
			B: "2014-atletico-madrid"
		},
		{
			A: "2020-bayern-munich",
			B: "2020-paris-saint-germain"
		},
		{
			A: "1960-real-madrid",
			B: "1960-eintracht-frankfurt"
		},
		{
			A: "1961-benfica",
			B: "1961-barcelona"
		},
		{
			A: "1962-benfica",
			B: "1962-real-madrid"
		},
		{
			A: "1967-celtic",
			B: "1967-inter-milan"
		},
		{
			A: "1968-man-united",
			B: "1968-benfica"
		},
		{
			A: "1974-bayern-munich",
			B: "1974-atletico-madrid"
		},
		{
			A: "1977-liverpool",
			B: "1977-borussia-monchengladbach"
		},
		{
			A: "1984-liverpool",
			B: "1984-roma"
		},
		{
			A: "1986-steaua-bucuresti",
			B: "1986-barcelona"
		},
		{
			A: "1989-milan",
			B: "1989-steaua-bucuresti"
		},
		{
			A: "1991-red-star-belgrade",
			B: "1991-marseille"
		},
		{
			A: "1992-barcelona",
			B: "1992-sampdoria"
		},
		{
			A: "1994-milan",
			B: "1994-barcelona"
		},
		{
			A: "1995-ajax",
			B: "1995-milan"
		},
		{
			A: "1997-borussia-dortmund",
			B: "1997-juventus"
		},
		{
			A: "2002-real-madrid",
			B: "2002-bayer-leverkusen"
		},
		{
			A: "2004-porto",
			B: "2004-monaco"
		},
		{
			A: "2009-barcelona",
			B: "2009-man-united"
		},
		{
			A: "2019-liverpool",
			B: "2019-tottenham"
		},
		{
			A: "2023-man-city",
			B: "2023-inter-milan"
		}
	]
};
var DAILY_DUEL_POOLS = [
	"brasileirao",
	"brasileirao2026",
	"english",
	"selecoes",
	"wc2026",
	"libertadores",
	"champions"
];
var DAILY_DUEL_POOLS_V2 = [
	"brasileirao",
	"brasileirao2026",
	"english",
	"selecoes",
	"wc2026",
	"libertadores",
	"champions",
	"euro"
];
var DAY_MS$2 = 24 * 36e5;
var ROLLOVER_MS$2 = 3 * 36e5;
var EXTRA_ROLLOVER_MS = 15 * 36e5;
var DAILY_DUEL_CUTOVER_DATE = "2026-07-17";
var DAILY_DUEL_EXTRA_FIRST_DATE = "2026-07-18";
function dailyDuelDayIndexForDate(date) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid Daily Duel date: ${date}`);
	const opening = Date.parse(`${date}T03:00:00.000Z`);
	if (!Number.isFinite(opening)) throw new Error(`Invalid Daily Duel date: ${date}`);
	const dayIndex = Math.floor((opening - ROLLOVER_MS$2) / DAY_MS$2);
	if (dailyDuelDateForDayIndex(dayIndex) !== date) throw new Error(`Invalid Daily Duel date: ${date}`);
	return dayIndex;
}
function dailyDuelDateForDayIndex(dayIndex) {
	return (/* @__PURE__ */ new Date(dayIndex * DAY_MS$2 + ROLLOVER_MS$2)).toISOString().slice(0, 10);
}
function dailyDuelExtraDayIndexForDate(date) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid extra Daily Duel date: ${date}`);
	const opening = Date.parse(`${date}T15:00:00.000Z`);
	if (!Number.isFinite(opening)) throw new Error(`Invalid extra Daily Duel date: ${date}`);
	const dayIndex = Math.floor((opening - EXTRA_ROLLOVER_MS) / DAY_MS$2);
	if (dailyDuelExtraDateForDayIndex(dayIndex) !== date) throw new Error(`Invalid extra Daily Duel date: ${date}`);
	return dayIndex;
}
function dailyDuelExtraDateForDayIndex(dayIndex) {
	return (/* @__PURE__ */ new Date(dayIndex * DAY_MS$2 + EXTRA_ROLLOVER_MS)).toISOString().slice(0, 10);
}
var DAILY_DUEL_CUTOVER_DAY_INDEX = dailyDuelDayIndexForDate(DAILY_DUEL_CUTOVER_DATE);
var DAILY_DUEL_EXTRA_FIRST_DAY_INDEX = dailyDuelExtraDayIndexForDate(DAILY_DUEL_EXTRA_FIRST_DATE);
var DUEL_ROTATION_V2_DAY_INDEX = dailyDuelDayIndexForDate("2026-08-04");
var DUEL_QUEUE_DAY_INDEX = dailyDuelDayIndexForDate("2026-08-05");
function scheduledDailyDuelForDay(dayIndex) {
	const date = dailyDuelDateForDayIndex(dayIndex);
	return DAILY_DUEL_CALENDAR.find((entry) => entry.date === date && entry.slot === "main") ?? DAILY_DUEL_SCHEDULE.find((entry) => entry.date === date);
}
function scheduledDailyExtraDuelForDay(dayIndex) {
	const date = dailyDuelExtraDateForDayIndex(dayIndex);
	return DAILY_DUEL_CALENDAR.find((entry) => entry.date === date && entry.slot === "extra") ?? DAILY_DUEL_EXTRA_SCHEDULE.find((entry) => entry.date === date);
}
function legacyScheduledDuel(dayIndex, slot) {
	const date = dailyDuelDateForDayIndex(dayIndex);
	return (slot === "main" ? DAILY_DUEL_SCHEDULE : DAILY_DUEL_EXTRA_SCHEDULE).find((entry) => entry.date === date);
}
function positiveModulo(value, divisor) {
	return (value % divisor + divisor) % divisor;
}
function rotationHash(...parts) {
	let hash = 2166136261;
	for (const part of parts) {
		const text = String(part);
		for (let index = 0; index < text.length; index++) {
			hash ^= text.charCodeAt(index);
			hash = Math.imul(hash, 16777619);
		}
		hash ^= 255;
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}
var V2_POOL_CYCLE_LENGTH = DAILY_DUEL_POOLS_V2.length;
var POST_V2_SCHEDULED_DAY_INDEXES = {
	main: DAILY_DUEL_SCHEDULE.map((entry) => dailyDuelDayIndexForDate(entry.date)).filter((dayIndex) => dayIndex >= DUEL_ROTATION_V2_DAY_INDEX).sort((a, b) => a - b),
	extra: DAILY_DUEL_EXTRA_SCHEDULE.map((entry) => dailyDuelExtraDayIndexForDate(entry.date)).filter((dayIndex) => dayIndex >= DUEL_ROTATION_V2_DAY_INDEX).sort((a, b) => a - b)
};
function scheduledDaysBefore(dayIndex, slot) {
	const scheduled = POST_V2_SCHEDULED_DAY_INDEXES[slot];
	let count = 0;
	while (count < scheduled.length && scheduled[count] < dayIndex) count++;
	return count;
}
function v2QueueIndexForDay(dayIndex, slot) {
	const calendarIndex = dayIndex - DUEL_ROTATION_V2_DAY_INDEX;
	if (dayIndex < DUEL_QUEUE_DAY_INDEX) return calendarIndex;
	return calendarIndex - scheduledDaysBefore(dayIndex, slot);
}
function v2PoolCycleForQueueIndex(queueIndex) {
	return Math.floor(queueIndex / V2_POOL_CYCLE_LENGTH);
}
function unrepairedV2PoolDeck(slot, cycle) {
	return shuffle([...DAILY_DUEL_POOLS_V2], mulberry32(rotationHash(slot, "pool", cycle)));
}
function repairV2PoolBoundary(deck, previous, sameDay) {
	for (let index = 0; index < 2; index++) {
		const conflicts = index === 0 ? [previous[previous.length - 2], previous[previous.length - 1]] : [previous[previous.length - 1]];
		if (!conflicts.includes(deck[index])) continue;
		for (let swapIndex = index + 1; swapIndex < deck.length - 2; swapIndex++) {
			if (conflicts.includes(deck[swapIndex])) continue;
			if (sameDay && (deck[swapIndex] === sameDay[index] || deck[index] === sameDay[swapIndex])) continue;
			[deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
			break;
		}
	}
	return deck;
}
function boundaryRepairedV2PoolDeck(slot, cycle) {
	return repairV2PoolBoundary(unrepairedV2PoolDeck(slot, cycle), unrepairedV2PoolDeck(slot, cycle - 1));
}
function calendarDayForV2QueueIndex(queueIndex, slot) {
	let dayIndex = DUEL_ROTATION_V2_DAY_INDEX + queueIndex;
	while (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX && legacyScheduledDuel(dayIndex, slot) !== void 0 || v2QueueIndexForDay(dayIndex, slot) < queueIndex) dayIndex++;
	return dayIndex;
}
function calendarDaysForExtraCycle(cycle) {
	return DAILY_DUEL_POOLS_V2.map((_, offset) => {
		return calendarDayForV2QueueIndex(cycle * V2_POOL_CYCLE_LENGTH + offset, "extra");
	});
}
function effectiveMainPoolsForExtraCycle(cycle) {
	return calendarDaysForExtraCycle(cycle).map((dayIndex) => {
		const scheduled = legacyScheduledDuel(dayIndex, "main");
		if (scheduled) return scheduled.pool;
		const mainQueueIndex = v2QueueIndexForDay(dayIndex, "main");
		const mainCycle = v2PoolCycleForQueueIndex(mainQueueIndex);
		const mainOffset = mainQueueIndex - mainCycle * V2_POOL_CYCLE_LENGTH;
		return boundaryRepairedV2PoolDeck("main", mainCycle)[mainOffset];
	});
}
function derangeV2PoolDeck(deck, main, protectedOffsets = /* @__PURE__ */ new Set()) {
	for (let index = 0; index < deck.length; index++) {
		if (deck[index] !== main[index]) continue;
		for (let step = 1; step < deck.length; step++) {
			const swapIndex = (index + step) % deck.length;
			if (protectedOffsets.has(index) || protectedOffsets.has(swapIndex)) continue;
			if (deck[swapIndex] === main[index] || deck[index] === main[swapIndex]) continue;
			[deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
			break;
		}
	}
	return deck;
}
function legacyV2ExtraPoolDeck(cycle) {
	const main = boundaryRepairedV2PoolDeck("main", cycle);
	const deck = derangeV2PoolDeck(unrepairedV2PoolDeck("extra", cycle), main);
	const previousMain = boundaryRepairedV2PoolDeck("main", cycle - 1);
	return repairV2PoolBoundary(deck, derangeV2PoolDeck(unrepairedV2PoolDeck("extra", cycle - 1), previousMain), main);
}
function calendarDerangedV2ExtraPoolDeck(cycle, main) {
	const protectedOffsets = /* @__PURE__ */ new Set();
	for (const [offset, dayIndex] of calendarDaysForExtraCycle(cycle).entries()) if (dayIndex < DUEL_QUEUE_DAY_INDEX) protectedOffsets.add(offset);
	return derangeV2PoolDeck(legacyV2ExtraPoolDeck(cycle), main, protectedOffsets);
}
function v2PoolDeck(slot, cycle) {
	if (slot === "main") return boundaryRepairedV2PoolDeck("main", cycle);
	const main = effectiveMainPoolsForExtraCycle(cycle);
	return repairV2PoolBoundary(calendarDerangedV2ExtraPoolDeck(cycle, main), cycle <= 0 ? legacyV2ExtraPoolDeck(cycle - 1) : calendarDerangedV2ExtraPoolDeck(cycle - 1, effectiveMainPoolsForExtraCycle(cycle - 1)), main);
}
function v2PoolForDay(dayIndex, slot) {
	const queueIndex = v2QueueIndexForDay(dayIndex, slot);
	const cycle = v2PoolCycleForQueueIndex(queueIndex);
	const offset = queueIndex - cycle * V2_POOL_CYCLE_LENGTH;
	return v2PoolDeck(slot, cycle)[offset];
}
function v2RivalryDeck(pool) {
	return shuffle([...DAILY_DUEL_RIVALRIES_V2[pool]], mulberry32(rotationHash(pool, "rivalry")));
}
function v2RivalryForDay(dayIndex, pool, slot) {
	const cycle = v2PoolCycleForQueueIndex(v2QueueIndexForDay(dayIndex, slot));
	const deck = v2RivalryDeck(pool);
	const offset = Math.floor(deck.length / 2);
	return deck[positiveModulo(cycle + (slot === "extra" ? offset : 0), deck.length)];
}
function dailyDuelPoolForDay(dayIndex) {
	const scheduled = scheduledDailyDuelForDay(dayIndex);
	if (scheduled) return scheduled.pool;
	if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2PoolForDay(dayIndex, "main");
	return DAILY_DUEL_POOLS[positiveModulo(dayIndex - DAILY_DUEL_CUTOVER_DAY_INDEX, DAILY_DUEL_POOLS.length)];
}
var DAILY_DUEL_EXTRA_POOL_SALT = 3;
var DAILY_DUEL_EXTRA_RIVALRY_SALT = 1;
function dailyExtraDuelPoolForDay(dayIndex) {
	const scheduled = scheduledDailyExtraDuelForDay(dayIndex);
	if (scheduled) return scheduled.pool;
	if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2PoolForDay(dayIndex, "extra");
	return DAILY_DUEL_POOLS[positiveModulo(dayIndex - DAILY_DUEL_CUTOVER_DAY_INDEX + DAILY_DUEL_EXTRA_POOL_SALT, DAILY_DUEL_POOLS.length)];
}
function dailyDuelPlanForDay(dayIndex) {
	const scheduled = scheduledDailyDuelForDay(dayIndex);
	if (scheduled) return {
		dayIndex,
		pool: scheduled.pool,
		source: "schedule",
		scheduled
	};
	const pool = dailyDuelPoolForDay(dayIndex);
	return {
		dayIndex,
		pool,
		source: "fallback",
		rivalry: dailyDuelRivalryForDay(dayIndex, pool)
	};
}
function dailyExtraDuelPlanForDay(dayIndex) {
	const scheduled = scheduledDailyExtraDuelForDay(dayIndex);
	if (scheduled) return {
		dayIndex,
		pool: scheduled.pool,
		source: "schedule",
		scheduled
	};
	const pool = dailyExtraDuelPoolForDay(dayIndex);
	return {
		dayIndex,
		pool,
		source: "fallback",
		rivalry: dailyExtraDuelRivalryForDay(dayIndex, pool)
	};
}
function dailyDuelRivalryForDay(dayIndex, pool) {
	if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2RivalryForDay(dayIndex, pool, "main");
	const rivalries = DAILY_DUEL_RIVALRIES[pool];
	return rivalries[positiveModulo(dayIndex, rivalries.length)];
}
function dailyExtraDuelRivalryForDay(dayIndex, pool) {
	if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2RivalryForDay(dayIndex, pool, "extra");
	const rivalries = DAILY_DUEL_RIVALRIES[pool];
	return rivalries[positiveModulo(dayIndex + DAILY_DUEL_EXTRA_RIVALRY_SALT, rivalries.length)];
}
function squadById(squads, squadId, pool) {
	const squad = squads.find((candidate) => candidate.id === squadId);
	if (!squad) throw new Error(`Daily Duel ${pool}: unknown squad ${squadId}`);
	return squad;
}
function playerByName(squad, playerName, pool) {
	const player = squad.players.find((candidate) => candidate.name === playerName);
	if (!player) throw new Error(`Daily Duel ${pool}: unknown player ${playerName} in ${squad.id}`);
	return player;
}
function handSetOverall(ref, side, pool) {
	const overall = ref.overall;
	if (overall === void 0) return void 0;
	if (overall < 40 || overall > 99 || !Number.isInteger(overall * 2)) throw new Error(`Daily Duel ${pool}: invalid ${side} overall ${overall} for ${ref.playerName} in ${ref.squadId}; expected 40..99 in 0.5 increments`);
	return overall;
}
function lexicalCompare(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}
function starPairCandidates(squadA, squadB, allowedPositions) {
	const fits = (player) => !allowedPositions || player.pos.some((position) => allowedPositions.has(position));
	const stars = (squad) => {
		const ranked = [...squad.players].filter(fits).sort((a, b) => b.overall - a.overall || lexicalCompare(a.name, b.name));
		return ranked.slice(0, Math.max(5, ranked.length >= 5 ? 5 : ranked.length));
	};
	return stars(squadA).flatMap((A) => stars(squadB).map((B) => ({
		A,
		B
	})));
}
function closestStarPair(squadA, squadB, allowedPositions) {
	const candidates = starPairCandidates(squadA, squadB, allowedPositions);
	candidates.sort((left, right) => {
		const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall);
		if (difference !== 0) return difference;
		const strength = right.A.overall + right.B.overall - (left.A.overall + left.B.overall);
		if (strength !== 0) return strength;
		return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name);
	});
	const winner = candidates[0];
	if (!winner) throw new Error(`Daily Duel: rivalry squads must contain players (${squadA.id}, ${squadB.id})`);
	return [winner.A, winner.B];
}
function strongestStarPairWithinGap(squadA, squadB, maxGap) {
	const candidates = starPairCandidates(squadA, squadB).filter(({ A, B }) => Math.abs(A.overall - B.overall) <= maxGap);
	if (candidates.length === 0) return closestStarPair(squadA, squadB);
	candidates.sort((left, right) => {
		const strength = right.A.overall + right.B.overall - (left.A.overall + left.B.overall);
		if (strength !== 0) return strength;
		const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall);
		if (difference !== 0) return difference;
		return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name);
	});
	const winner = candidates[0];
	return [winner.A, winner.B];
}
function v2StarPairWithinGap(squadA, squadB, maxGap, pool, slot, queueDayIndex, allowedPositions) {
	const candidates = starPairCandidates(squadA, squadB, allowedPositions).filter(({ A, B }) => Math.abs(A.overall - B.overall) <= maxGap);
	if (candidates.length === 0) return closestStarPair(squadA, squadB, allowedPositions);
	candidates.sort((left, right) => {
		const strength = right.A.overall + right.B.overall - (left.A.overall + left.B.overall);
		if (strength !== 0) return strength;
		const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall);
		if (difference !== 0) return difference;
		return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name);
	});
	const candidateCount = Math.min(4, candidates.length);
	const winner = candidates[rotationHash(pool, slot, queueDayIndex) % candidateCount];
	return [winner.A, winner.B];
}
function resolvedDuel(dayIndex, pool, source, A, B, squads, equalizedOverallOverride) {
	if (A.squadId === B.squadId) throw new Error(`Daily Duel ${pool}: both sides use ${A.squadId}`);
	const squadA = squadById(squads, A.squadId, pool);
	const squadB = squadById(squads, B.squadId, pool);
	const playerA = playerByName(squadA, A.playerName, pool);
	const playerB = playerByName(squadB, B.playerName, pool);
	const equalizedOverall = equalizedOverallOverride ?? (playerA.overall + playerB.overall) / 2;
	const overallA = handSetOverall(A, "A", pool) ?? equalizedOverall;
	const overallB = handSetOverall(B, "B", pool) ?? equalizedOverall;
	return {
		dayIndex,
		pool,
		source,
		equalizedOverall,
		equalized: overallA === overallB,
		A: {
			...A,
			originalOverall: playerA.overall,
			overall: overallA
		},
		B: {
			...B,
			originalOverall: playerB.overall,
			overall: overallB
		}
	};
}
function fallbackDailyDuelForPool(dayIndex, pool, squads) {
	return fallbackDuelForPool(dayIndex, pool, squads, dailyDuelRivalryForDay(dayIndex, pool), "main");
}
var FALLBACK_STAR_PAIR_GAP_GATE_DAY_INDEX = dailyDuelDayIndexForDate("2026-07-21");
var FALLBACK_STAR_PAIR_MAX_GAP = 3;
var DAILY_DUEL_FORMATION_V2_DAY_INDEX = dailyDuelDayIndexForDate("2026-08-06");
var ALL_DUEL_FORMATION_IDS = [
	"4-3-3",
	"4-4-2",
	"4-2-3-1",
	"3-5-2",
	"4-2-4",
	"4-3-2-1",
	"5-3-2",
	"5-4-1",
	"3-4-3"
];
var FULL_COVERAGE_FORMATION_IDS = [
	"4-3-3",
	"4-2-3-1",
	"4-2-4",
	"3-4-3"
];
var FORMATION_POSITIONS = Object.fromEntries(FORMATIONS.map((formation) => [formation.id, new Set(formation.slots.map((slot) => slot.pos))]));
/**
* The shape a Duel day is played in, drawn from its own seed rather than the challenge stream so
* the pair selector can read it without recomputing the challenge.
*/
function dailyDuelFormationForDay(dayIndex, pool, slot, curated, curatedPositions) {
	const hash = rotationHash("formation", pool, slot, dayIndex);
	if (!curated) return ALL_DUEL_FORMATION_IDS[hash % ALL_DUEL_FORMATION_IDS.length];
	const wide = ALL_DUEL_FORMATION_IDS[hash % ALL_DUEL_FORMATION_IDS.length];
	const slots = FORMATION_POSITIONS[wide];
	if (curatedPositions !== void 0 && curatedPositions.length > 0 && slots !== void 0 && curatedPositions.every((position) => slots.has(position))) return wide;
	return FULL_COVERAGE_FORMATION_IDS[hash % FULL_COVERAGE_FORMATION_IDS.length];
}
/** Every position the day's curated pair occupies, or undefined when the day is a fallback. */
function curatedDuelPositionsForDay(dayIndex, slot) {
	const entry = slot === "extra" ? scheduledDailyExtraDuelForDay(dayIndex) : scheduledDailyDuelForDay(dayIndex);
	if (!entry) return void 0;
	const positions = [...entry.A.pos ?? [], ...entry.B.pos ?? []];
	return entry.A.pos && entry.B.pos ? [...new Set(positions)] : void 0;
}
function duelFormationPositionsForDay(dayIndex, pool, slot) {
	if (dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX) return void 0;
	return FORMATION_POSITIONS[dailyDuelFormationForDay(dayIndex, pool, slot, false)];
}
function fallbackDuelForPool(dayIndex, pool, squads, rivalry, slot) {
	const squadA = squadById(squads, rivalry.A, pool);
	const squadB = squadById(squads, rivalry.B, pool);
	const [playerA, playerB] = dayIndex >= DUEL_ROTATION_V2_DAY_INDEX ? v2StarPairWithinGap(squadA, squadB, FALLBACK_STAR_PAIR_MAX_GAP, pool, slot, DUEL_ROTATION_V2_DAY_INDEX + v2QueueIndexForDay(dayIndex, slot), duelFormationPositionsForDay(dayIndex, pool, slot)) : dayIndex >= FALLBACK_STAR_PAIR_GAP_GATE_DAY_INDEX ? strongestStarPairWithinGap(squadA, squadB, FALLBACK_STAR_PAIR_MAX_GAP) : closestStarPair(squadA, squadB);
	return resolvedDuel(dayIndex, pool, "fallback", {
		squadId: squadA.id,
		playerName: playerA.name
	}, {
		squadId: squadB.id,
		playerName: playerB.name
	}, squads);
}
function fallbackDailyExtraDuelForPool(dayIndex, pool, squads) {
	return fallbackDuelForPool(dayIndex, pool, squads, dailyExtraDuelRivalryForDay(dayIndex, pool), "extra");
}
function resolveDailyDuel(dayIndex, squads) {
	const scheduled = scheduledDailyDuelForDay(dayIndex);
	if (scheduled) return resolvedDuel(dayIndex, scheduled.pool, "schedule", scheduled.A, scheduled.B, squads, scheduled.equalizedOverall);
	return fallbackDailyDuelForPool(dayIndex, dailyDuelPoolForDay(dayIndex), squads);
}
function resolveDailyExtraDuel(dayIndex, squads) {
	const scheduled = scheduledDailyExtraDuelForDay(dayIndex);
	if (scheduled) return resolvedDuel(dayIndex, scheduled.pool, "schedule", scheduled.A, scheduled.B, squads, scheduled.equalizedOverall);
	return fallbackDailyExtraDuelForPool(dayIndex, dailyExtraDuelPoolForDay(dayIndex), squads);
}
//#endregion
//#region src/i18n.ts
var displayTextTransform;
function displayText(text) {
	return displayTextTransform ? displayTextTransform(text, current) : text;
}
var LANG_KEY = "38-0:lang";
function detectLang() {
	try {
		const saved = localStorage.getItem(LANG_KEY);
		if (saved === "pt" || saved === "en" || saved === "es") return saved;
	} catch {}
	if (typeof location !== "undefined" && /\.com\.br$/i.test(location.hostname)) return "pt";
	if (typeof navigator !== "undefined" && /^es/i.test(navigator.language || "")) return "es";
	return "en";
}
var current = detectLang();
function L(pt, en, es) {
	if (current === "pt") return displayText(pt);
	if (current === "es") return displayText(es ?? en);
	return displayText(en);
}
var NATION_NAMES = {
	Algeria: {
		pt: "Argélia",
		es: "Argelia"
	},
	Argentina: {
		pt: "Argentina",
		es: "Argentina"
	},
	Australia: {
		pt: "Austrália",
		es: "Australia"
	},
	Austria: {
		pt: "Áustria",
		es: "Austria"
	},
	Belgium: {
		pt: "Bélgica",
		es: "Bélgica"
	},
	Bolivia: {
		pt: "Bolívia",
		es: "Bolivia"
	},
	"Bosnia and Herzegovina": {
		pt: "Bósnia e Herzegovina",
		es: "Bosnia y Herzegovina"
	},
	Brazil: {
		pt: "Brasil",
		es: "Brasil"
	},
	Bulgaria: {
		pt: "Bulgária",
		es: "Bulgaria"
	},
	Cameroon: {
		pt: "Camarões",
		es: "Camerún"
	},
	Canada: {
		pt: "Canadá",
		es: "Canadá"
	},
	"Cape Verde": {
		pt: "Cabo Verde",
		es: "Cabo Verde"
	},
	Chile: {
		pt: "Chile",
		es: "Chile"
	},
	Colombia: {
		pt: "Colômbia",
		es: "Colombia"
	},
	"Costa Rica": {
		pt: "Costa Rica",
		es: "Costa Rica"
	},
	Croatia: {
		pt: "Croácia",
		es: "Croacia"
	},
	Curacao: {
		pt: "Curaçao",
		es: "Curazao"
	},
	"Czech Republic": {
		pt: "República Tcheca",
		es: "República Checa"
	},
	Czechia: {
		pt: "Tchéquia",
		es: "Chequia"
	},
	Czechoslovakia: {
		pt: "Tchecoslováquia",
		es: "Checoslovaquia"
	},
	"DR Congo": {
		pt: "RD Congo",
		es: "RD Congo"
	},
	Denmark: {
		pt: "Dinamarca",
		es: "Dinamarca"
	},
	Ecuador: {
		pt: "Equador",
		es: "Ecuador"
	},
	Egypt: {
		pt: "Egito",
		es: "Egipto"
	},
	England: {
		pt: "Inglaterra",
		es: "Inglaterra"
	},
	"FR Yugoslavia": {
		pt: "RF Iugoslávia",
		es: "RF Yugoslavia"
	},
	France: {
		pt: "França",
		es: "Francia"
	},
	Georgia: {
		pt: "Geórgia",
		es: "Georgia"
	},
	Germany: {
		pt: "Alemanha",
		es: "Alemania"
	},
	Ghana: {
		pt: "Gana",
		es: "Ghana"
	},
	Greece: {
		pt: "Grécia",
		es: "Grecia"
	},
	Haiti: {
		pt: "Haiti",
		es: "Haití"
	},
	Honduras: {
		pt: "Honduras",
		es: "Honduras"
	},
	Hungary: {
		pt: "Hungria",
		es: "Hungría"
	},
	Iceland: {
		pt: "Islândia",
		es: "Islandia"
	},
	Iran: {
		pt: "Irã",
		es: "Irán"
	},
	Iraq: {
		pt: "Iraque",
		es: "Irak"
	},
	Italy: {
		pt: "Itália",
		es: "Italia"
	},
	"Ivory Coast": {
		pt: "Costa do Marfim",
		es: "Costa de Marfil"
	},
	Japan: {
		pt: "Japão",
		es: "Japón"
	},
	Jordan: {
		pt: "Jordânia",
		es: "Jordania"
	},
	Mexico: {
		pt: "México",
		es: "México"
	},
	Morocco: {
		pt: "Marrocos",
		es: "Marruecos"
	},
	Netherlands: {
		pt: "Holanda",
		es: "Países Bajos"
	},
	"New Zealand": {
		pt: "Nova Zelândia",
		es: "Nueva Zelanda"
	},
	Nigeria: {
		pt: "Nigéria",
		es: "Nigeria"
	},
	"North Korea": {
		pt: "Coreia do Norte",
		es: "Corea del Norte"
	},
	"Northern Ireland": {
		pt: "Irlanda do Norte",
		es: "Irlanda del Norte"
	},
	Norway: {
		pt: "Noruega",
		es: "Noruega"
	},
	Panama: {
		pt: "Panamá",
		es: "Panamá"
	},
	Paraguay: {
		pt: "Paraguai",
		es: "Paraguay"
	},
	Peru: {
		pt: "Peru",
		es: "Perú"
	},
	Poland: {
		pt: "Polônia",
		es: "Polonia"
	},
	Portugal: {
		pt: "Portugal",
		es: "Portugal"
	},
	Qatar: {
		pt: "Catar",
		es: "Catar"
	},
	"Republic of Ireland": {
		pt: "Irlanda",
		es: "Irlanda"
	},
	Romania: {
		pt: "Romênia",
		es: "Rumanía"
	},
	Russia: {
		pt: "Rússia",
		es: "Rusia"
	},
	"Saudi Arabia": {
		pt: "Arábia Saudita",
		es: "Arabia Saudita"
	},
	Scotland: {
		pt: "Escócia",
		es: "Escocia"
	},
	Senegal: {
		pt: "Senegal",
		es: "Senegal"
	},
	Slovakia: {
		pt: "Eslováquia",
		es: "Eslovaquia"
	},
	Slovenia: {
		pt: "Eslovênia",
		es: "Eslovenia"
	},
	"South Africa": {
		pt: "África do Sul",
		es: "Sudáfrica"
	},
	"South Korea": {
		pt: "Coreia do Sul",
		es: "Corea del Sur"
	},
	"Soviet Union": {
		pt: "União Soviética",
		es: "Unión Soviética"
	},
	Spain: {
		pt: "Espanha",
		es: "España"
	},
	Sweden: {
		pt: "Suécia",
		es: "Suecia"
	},
	Switzerland: {
		pt: "Suíça",
		es: "Suiza"
	},
	Tunisia: {
		pt: "Tunísia",
		es: "Túnez"
	},
	Turkey: {
		pt: "Turquia",
		es: "Turquía"
	},
	Ukraine: {
		pt: "Ucrânia",
		es: "Ucrania"
	},
	"United States": {
		pt: "Estados Unidos",
		es: "Estados Unidos"
	},
	Uruguay: {
		pt: "Uruguai",
		es: "Uruguay"
	},
	Uzbekistan: {
		pt: "Uzbequistão",
		es: "Uzbekistán"
	},
	Venezuela: {
		pt: "Venezuela",
		es: "Venezuela"
	},
	Wales: {
		pt: "País de Gales",
		es: "Gales"
	},
	"West Germany": {
		pt: "Alemanha Ocidental",
		es: "Alemania Occidental"
	},
	Yugoslavia: {
		pt: "Iugoslávia",
		es: "Yugoslavia"
	}
};
function nationName(club) {
	if (current === "en") return club;
	const n = NATION_NAMES[club];
	if (!n) return club;
	return current === "pt" ? n.pt : n.es;
}
function teamLabel(club, year) {
	return year === 2026 ? nationName(club) : `${nationName(club)} ${year}`;
}
function teamLabelLocalized(club, year) {
	const nation = NATION_NAMES[club];
	const names = {
		pt: nation?.pt ?? club,
		en: club,
		es: nation?.es ?? club
	};
	if (year === 2026) return names;
	return {
		pt: `${names.pt} ${year}`,
		en: `${names.en} ${year}`,
		es: `${names.es} ${year}`
	};
}
//#endregion
//#region src/engine/assignment.ts
var REAL_ASSIGNMENT_BONUS = 1e6;
var INVALID_COST = 1e9;
function maximumWeightAssignment(slotCount, candidateCount, weight) {
	if (slotCount <= 0) return [];
	const columnCount = candidateCount + slotCount;
	const costs = Array.from({ length: slotCount }, (_, slot) => Array.from({ length: columnCount }, (_, candidate) => {
		if (candidate >= candidateCount) return 0;
		const value = weight(slot, candidate);
		return value === null || !Number.isFinite(value) ? INVALID_COST : -(REAL_ASSIGNMENT_BONUS + value);
	}));
	const rowPotential = new Array(slotCount + 1).fill(0);
	const columnPotential = new Array(columnCount + 1).fill(0);
	const matchedRow = new Array(columnCount + 1).fill(0);
	const previousColumn = new Array(columnCount + 1).fill(0);
	for (let row = 1; row <= slotCount; row++) {
		matchedRow[0] = row;
		let column = 0;
		const minimum = new Array(columnCount + 1).fill(Infinity);
		const used = new Array(columnCount + 1).fill(false);
		do {
			used[column] = true;
			const activeRow = matchedRow[column];
			let delta = Infinity;
			let nextColumn = 0;
			for (let candidate = 1; candidate <= columnCount; candidate++) {
				if (used[candidate]) continue;
				const reduced = costs[activeRow - 1][candidate - 1] - rowPotential[activeRow] - columnPotential[candidate];
				if (reduced < minimum[candidate]) {
					minimum[candidate] = reduced;
					previousColumn[candidate] = column;
				}
				if (minimum[candidate] < delta) {
					delta = minimum[candidate];
					nextColumn = candidate;
				}
			}
			for (let candidate = 0; candidate <= columnCount; candidate++) if (used[candidate]) {
				rowPotential[matchedRow[candidate]] += delta;
				columnPotential[candidate] -= delta;
			} else minimum[candidate] -= delta;
			column = nextColumn;
		} while (matchedRow[column] !== 0);
		do {
			const nextColumn = previousColumn[column];
			matchedRow[column] = matchedRow[nextColumn];
			column = nextColumn;
		} while (column !== 0);
	}
	const result = new Array(slotCount).fill(null);
	for (let column = 1; column <= columnCount; column++) {
		const row = matchedRow[column];
		const candidate = column - 1;
		if (row === 0 || candidate >= candidateCount) continue;
		if (weight(row - 1, candidate) !== null) result[row - 1] = candidate;
	}
	return result;
}
//#endregion
//#region src/engine/engineVersion.ts
var ENGINE_VERSION = 8;
var PREVIOUS_ENGINE_VERSION = 7;
/** The versions this build plays. Anything else is another build's (client behind or ahead). */
var SUPPORTED_ENGINE_VERSIONS = [7, 8];
var ENGINE_VERSION_STARTS_AT = "2026-11-30T03:00:00Z";
var ENGINE_VERSION_STARTS_AT_MS = Date.parse(ENGINE_VERSION_STARTS_AT);
function isSupportedEngineVersion(value) {
	return typeof value === "number" && SUPPORTED_ENGINE_VERSIONS.includes(value);
}
/** The version a game, a room or a Daily that starts at `atMs` plays. */
function engineVersionAt(atMs, startsAtMs = ENGINE_VERSION_STARTS_AT_MS) {
	return atMs >= (Number.isFinite(startsAtMs) ? startsAtMs : ENGINE_VERSION_STARTS_AT_MS) ? 8 : 7;
}
/**
* The version of the Daily of a day (`challengeDayIndex`): the one live when that Daily opens, at
* 03:00 UTC (0h Brasília). It is a property of the day, not of the moment the run is played or
* submitted, so a run started at 23h59 and finished at 0h01 stays on the version of its day. The
* extra slot (12h) belongs to the same day and plays the same version.
*/
function engineVersionForDailyDay(dayIndex, startsAtMs = ENGINE_VERSION_STARTS_AT_MS) {
	return engineVersionAt(dayIndex * 864e5 + 3 * 36e5, startsAtMs);
}
var BR_WINS_TIEBREAK_FROM_ENGINE_VERSION = Number.MAX_SAFE_INTEGER;
var BUNDESLIGA_POSITIONS_CATALOG_REVISION = "v8-bundesliga-positions";
//#endregion
//#region src/engine/positionCatalog.ts
function usesPositionCatalog(catalogRevision, engineVersion = 8) {
	return engineVersion === 8 && (catalogRevision === "v8-league-positions" || catalogRevision === "v8-bundesliga-history" || catalogRevision === "v8-bundesliga-positions");
}
/** Revision C's own rules on top of B's: the German history pool, its identities and calibration. */
function usesBundesligaHistoryCatalog(catalogRevision, engineVersion = 8) {
	return engineVersion === 8 && catalogRevision === "v8-bundesliga-history";
}
/**
* Revision D's own rules on top of A's (not B's: the Sudamericana was never a reviewed league): the
* expanded Sudamericana pool, its identities and its rivalEdge.
*/
function usesSudamericanaExpansionCatalog(catalogRevision, engineVersion = 8) {
	return engineVersion === 8 && catalogRevision === "v8-sudamericana-expansion";
}
//#endregion
//#region src/engine/team.ts
function avg(ns) {
	return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : 0;
}
function ratingsFromXI(xi) {
	const by = {
		def: [],
		mid: [],
		atk: []
	};
	for (const p of xi) by[SECTOR[p.pos]].push(p.overall);
	const def = avg(by.def);
	const mid = avg(by.mid);
	const atk = avg(by.atk);
	return {
		def,
		mid,
		atk,
		overall: def * .35 + mid * .3 + atk * .35
	};
}
var NATURAL_ROLE_BONUS = 1e4;
var REVIEWED_LEAGUES = new Set([
	"argentina",
	"bundesliga",
	"ligamx",
	"ligue1",
	"mls",
	"seriea"
]);
var GENERIC_POSITIONS = new Set([
	"ZAG/LD/LE",
	"VOL/MEI",
	"CA/PD/PE"
]);
var BUNDESLIGA_HISTORY_GENERIC_POSITIONS = new Set(["ZAG/LD/LE", "CA/PD/PE"]);
function assignXI(players, formation, naturalOnly) {
	return maximumWeightAssignment(formation.slots.length, players.length, (slotIndex, playerIndex) => {
		const pos = formation.slots[slotIndex].pos;
		const player = players[playerIndex];
		if (player.pos.includes(pos)) return NATURAL_ROLE_BONUS + player.overall;
		if (naturalOnly || pos === "GOL" || player.pos.includes("GOL")) return null;
		return player.overall - 6;
	}).flatMap((playerIndex, slotIndex) => {
		if (playerIndex === null) return [];
		const pos = formation.slots[slotIndex].pos;
		const player = players[playerIndex];
		const penalty = player.pos.includes(pos) ? 0 : 6;
		return [{
			pos,
			player: {
				...player,
				overall: player.overall - penalty
			}
		}];
	});
}
function bestXI(squad, formation = FORMATIONS[1], catalogRevision) {
	if (!usesPositionCatalog(catalogRevision) || !squad.league || !REVIEWED_LEAGUES.has(squad.league)) return assignXI(squad.players, formation, false);
	const generic = usesBundesligaHistoryCatalog(catalogRevision) && squad.league === "bundesliga" ? BUNDESLIGA_HISTORY_GENERIC_POSITIONS : GENERIC_POSITIONS;
	const qualified = squad.players.filter((player) => !generic.has(player.pos.join("/")));
	for (const candidate of [formation, ...FORMATIONS.filter((f) => f.id !== formation.id)]) {
		if (candidate.slots.length !== 11) continue;
		const xi = assignXI(qualified, candidate, true);
		if (xi.length === 11) return xi;
	}
	throw new Error(`No natural XI for reviewed squad ${squad.id}`);
}
function squadRatings(squad) {
	return ratingsFromXI(bestXI(squad).map((e) => ({
		pos: e.pos,
		overall: e.player.overall
	})));
}
function xiEntries(squad, formation = FORMATIONS[1], catalogRevision) {
	return bestXI(squad, formation, catalogRevision).map((e) => ({
		pos: e.pos,
		name: e.player.name,
		overall: e.player.overall
	}));
}
function squadOpponent(squad, catalogRevision) {
	const xi = xiEntries(squad, FORMATIONS[1], catalogRevision);
	return {
		team: {
			id: squad.id,
			sourceLeague: squad.league ?? "brasileirao",
			name: teamLabel(squad.club, squad.year),
			shortName: squad.shortName,
			colors: squad.colors,
			ratings: ratingsFromXI(xi),
			mods: {
				own: 1,
				opp: 1
			},
			form: 0,
			isUser: false
		},
		xi
	};
}
var homonyms_default$2 = {
	adaozinho: [
		["1950-brazil"],
		["1976-corinthians-vice"],
		["1992-internacional-cdb"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	ademir: [
		["1974-vasco"],
		["1983-gremio-lib"],
		["1974-sao-paulo-lib-vice"]
	],
	adilson: [
		[
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1991-sao-paulo",
			"1992-sao-paulo-lib"
		],
		["1995-gremio-lib", "1996-gremio"],
		["1980-internacional-lib-vice"]
	],
	adriano: [
		["1978-guarani"],
		["1992-flamengo"],
		["2001-athletico-pr"],
		[
			"2009-flamengo",
			"2011-corinthians",
			"2008-inter-milan"
		],
		["2011-santos-lib", "2013-gremio-vice"]
	],
	ailton: [
		["1990-flamengo-cdb", "1996-gremio"],
		[
			"1997-cruzeiro-lib",
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2005-pumas-unam-sula"]
	],
	alan: [[
		"2008-fluminense-lib-vice",
		"2010-fluminense",
		"2009-fluminense-sula"
	], ["2015-londrina-c"]],
	"alan franco": [[
		"2019-independiente-del-valle-lib",
		"2024-atletico-mg-lib-vice",
		"2026-atletico-mg",
		"2026-ecuador",
		"2025-atletico-mg-sula"
	], ["2023-sao-paulo-cdb", "2017-independiente-sula"]],
	"alejandro silva": [["1973-colo-colo-lib"], ["2013-olimpia-lib", "2017-lanus-lib"]],
	alex: [
		["1995-botafogo"],
		["1998-vasco-lib"],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2003-cruzeiro",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"copaamerica-1999-brazil",
			"copaamerica-2004-brazil"
		],
		[
			"2002-santos",
			"2003-santos-vice",
			"2012-paris-saint-germain",
			"2013-paris-saint-germain",
			"2014-paris-saint-germain",
			"2008-chelsea",
			"2009-chelsea",
			"2010-chelsea",
			"2011-chelsea"
		],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2011-corinthians",
			"2012-corinthians-lib",
			"2008-internacional-sula"
		]
	],
	alexandre: [["1978-guarani"], ["1991-sao-paulo", "1992-sao-paulo-lib"]],
	alisson: [
		[
			"2014-cruzeiro",
			"2017-cruzeiro-cdb",
			"2023-sao-paulo-cdb",
			"2022-sao-paulo-sula"
		],
		[
			"2019-liverpool",
			"copaamerica-2019-brazil",
			"2020-liverpool",
			"copaamerica-2021-brazil",
			"2022-liverpool",
			"2025-liverpool",
			"2026-brazil"
		],
		["2024-atletico-mg-lib-vice"]
	],
	allan: [
		["2021-atletico-mg", "2025-flamengo"],
		[
			"2011-vasco-vice",
			"2024-botafogo",
			"2016-napoli",
			"2018-napoli",
			"2019-napoli",
			"2026-botafogo"
		],
		["2025-palmeiras-vice", "2026-palmeiras-lib"]
	],
	almir: [["1963-santos-lib"], ["1981-sao-paulo-vice", "1985-coritiba"]],
	amaral: [
		["1978-guarani"],
		[
			"1993-palmeiras",
			"1994-palmeiras",
			"1997-palmeiras-vice",
			"1998-corinthians",
			"1999-corinthians"
		],
		["2010-goias-sula", "2015-palmeiras-cdb"]
	],
	anderson: [
		["2002-corinthians-vice", "2009-cruzeiro-lib-vice"],
		[
			"2005-gremio-b",
			"copaamerica-2007-brazil",
			"2008-man-united",
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2013-man-united",
			"2008-manchester-united",
			"2009-manchester-united",
			"2011-manchester-united"
		],
		["2012-fluminense"],
		["2022-athletico-pr-lib-vice", "2024-cruzeiro-sula"]
	],
	andre: [
		["1985-coritiba"],
		["2023-fluminense-lib"],
		["2012-atletico-mg-vice"]
	],
	"andre luis": [
		["1980-internacional-lib-vice"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos"
		],
		["2026-mirassol"]
	],
	"andre luiz": [
		["1993-sao-paulo-lib", "1994-sao-paulo-lib-vice"],
		["2009-sao-raimundo-pa-d"],
		["2013-palmeiras-b"]
	],
	andrey: [["2009-cruzeiro-lib-vice"], ["2017-parana-b"]],
	"antonio carlos": [[
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-palmeiras",
		"1994-palmeiras",
		"2007-santos-vice"
	], ["2018-palmeiras"]],
	arlindo: [["copaamerica-1919-brazil"], [
		"1971-sao-paulo-vice",
		"1973-sao-paulo-vice",
		"1974-sao-paulo-lib-vice"
	]],
	artur: [
		["2003-cruzeiro"],
		[
			"2023-palmeiras",
			"2021-red-bull-bragantino-sula",
			"2026-sao-paulo"
		],
		["2020-columbus-crew"],
		["2013-ponte-preta-sula", "2012-palmeiras-cdb"]
	],
	basilio: [
		["1976-corinthians-vice"],
		["2000-palmeiras-lib-vice", "2004-santos"],
		["2010-abc-c"]
	],
	batista: [["1963-santos-lib"], [
		"1975-internacional",
		"1976-internacional",
		"1979-internacional",
		"1982-gremio-vice",
		"1980-internacional-lib-vice",
		"copaamerica-1979-brazil",
		"1982-brazil"
	]],
	bento: [["1990-benfica"], ["2022-athletico-pr-lib-vice", "2021-athletico-pr-sula"]],
	bernardo: [
		[
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1991-sao-paulo",
			"1995-corinthians-cdb"
		],
		["2009-cruzeiro-lib-vice", "2011-vasco-vice"],
		["2017-rb-leipzig"]
	],
	betao: [
		["1987-sport"],
		["2005-corinthians"],
		["1983-santos-vice"]
	],
	beto: [
		["1971-atletico-mg"],
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib"
		],
		["1995-botafogo"]
	],
	bobo: [["1988-bahia", "1989-sao-paulo-vice"], ["2005-corinthians"]],
	bruno: [["2009-flamengo"], ["2012-fluminense"]],
	"bruno henrique": [[
		"2015-corinthians",
		"2017-palmeiras-vice",
		"2018-palmeiras"
	], [
		"2019-flamengo",
		"2020-flamengo",
		"2021-flamengo-vice",
		"2022-flamengo-lib",
		"2025-flamengo"
	]],
	capitao: [
		["1978-guarani"],
		["1986-sao-paulo"],
		["1996-portuguesa-vice"]
	],
	careca: [["1971-atletico-mg"], ["1978-guarani", "1986-sao-paulo"]],
	"carlos alberto": [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1983-flamengo"
		],
		[
			"2005-corinthians",
			"2008-sao-paulo",
			"2008-werder-bremen",
			"2004-porto",
			"2007-fluminense-cdb",
			"2009-vasco-b"
		],
		["2010-goias-sula"]
	],
	"carlos eduardo": [["2007-gremio-lib-vice", "2013-flamengo-cdb"], ["2026-mirassol", "2009-fluminense-sula"]],
	"carlos fernandez": [["1962-penarol-lib"], ["2014-sevilla"]],
	"carlos miguel": [[
		"1994-gremio-cdb",
		"1995-gremio-lib",
		"1996-gremio",
		"1997-gremio-cdb"
	], [
		"2025-palmeiras-vice",
		"2026-palmeiras",
		"2026-palmeiras-lib"
	]],
	"carlos perez": [["1965-penarol-lib"], ["2001-cruz-azul-lib"]],
	casemiro: [[
		"1981-gremio",
		"1982-gremio-vice",
		"1983-gremio-lib",
		"1984-gremio-lib-vice",
		"1988-internacional-vice"
	], [
		"copaamerica-2019-brazil",
		"copaamerica-2021-brazil",
		"2024-man-united",
		"2026-brazil",
		"2014-real-madrid",
		"2016-real-madrid",
		"2017-real-madrid",
		"2018-real-madrid",
		"2022-real-madrid"
	]],
	cassio: [
		["1989-vasco"],
		[
			"2012-corinthians-lib",
			"2015-corinthians",
			"2017-corinthians",
			"2024-cruzeiro-sula",
			"2026-cruzeiro",
			"copaamerica-2019-brazil"
		],
		["2009-fluminense-sula"]
	],
	cesar: [
		["1983-gremio-lib"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2017-flamengo-sula"
		],
		["2000-sao-caetano-vice", "2008-inter-milan"],
		["2013-ponte-preta-sula"]
	],
	"cesar sampaio": [[
		"1993-palmeiras",
		"1994-palmeiras",
		"copaamerica-1995-brazil",
		"copaamerica-1997-brazil",
		"1998-brazil",
		"1998-palmeiras-cdb",
		"1999-palmeiras-lib",
		"2000-palmeiras-lib-vice"
	], ["2023-ferroviario-d"]],
	charles: [
		["1988-bahia"],
		["2011-santos-lib"],
		[
			"2025-corinthians-cdb",
			"2019-sport-b",
			"2026-corinthians"
		]
	],
	chicao: [
		[
			"1973-sao-paulo-vice",
			"1977-sao-paulo",
			"1980-atletico-mg-vice",
			"1974-sao-paulo-lib-vice",
			"copaamerica-1979-brazil"
		],
		[
			"2011-corinthians",
			"2012-corinthians-lib",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		["1992-botafogo-vice"]
	],
	china: [
		["1968-palmeiras-lib-vice"],
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib",
			"copaamerica-1983-brazil",
			"1984-gremio-lib-vice",
			"1984-vasco-vice"
		],
		["1993-vitoria-vice"],
		["2007-coritiba-b"]
	],
	claudinho: [
		["1978-guarani"],
		["1983-gremio-lib"],
		["1993-vitoria-vice"]
	],
	claudio: [
		["1974-vasco"],
		["1987-sport"],
		[
			"1992-flamengo",
			"1993-palmeiras",
			"1994-palmeiras"
		],
		["1995-botafogo"]
	],
	cleber: [["1987-sport"], [
		"1993-palmeiras",
		"1994-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib"
	]],
	dagoberto: [["1990-corinthians"], [
		"2004-athletico-pr-vice",
		"2007-sao-paulo",
		"2008-sao-paulo",
		"2013-cruzeiro",
		"2014-cruzeiro"
	]],
	daniel: [
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2022-internacional-vice"],
		["2022-mirassol-c"]
	],
	danilo: [
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2011-corinthians",
			"2012-corinthians-lib",
			"2015-corinthians"
		],
		[
			"2011-santos-lib",
			"2025-flamengo",
			"2026-flamengo",
			"2026-brazil",
			"2020-juventus",
			"2016-real-madrid",
			"2017-real-madrid",
			"2018-man-city",
			"2019-man-city",
			"copaamerica-2021-brazil"
		],
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2026-botafogo"
		],
		["2016-chapecoense-sula"]
	],
	dida: [["1985-coritiba"], [
		"1993-vitoria-vice",
		"1998-cruzeiro-vice",
		"1999-corinthians",
		"2013-gremio-vice"
	]],
	diego: [
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"copaamerica-2004-brazil",
			"copaamerica-2007-brazil",
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2014-atletico-madrid",
			"2012-atletico-madrid",
			"2008-werder-bremen",
			"2017-flamengo-sula"
		],
		[
			"2004-athletico-pr-vice",
			"2005-athletico-pr-lib-vice",
			"2008-fluminense-lib-vice"
		],
		["2006-flamengo-cdb"],
		["2009-corinthians-cdb"]
	],
	"diego souza": [[
		"2006-flamengo-cdb",
		"2007-gremio-lib-vice",
		"2011-vasco-vice",
		"2022-gremio-b"
	], ["2011-portuguesa-b"]],
	dodo: [
		["2004-santo-andre"],
		["2008-fluminense-lib-vice"],
		["2021-atletico-mg", "2014-roma"]
	],
	douglas: [
		["2002-santos"],
		[
			"2012-corinthians-lib",
			"2008-corinthians-b",
			"2009-corinthians-cdb",
			"2016-gremio-cdb"
		],
		[
			"2014-sao-paulo-vice",
			"2010-goias-sula",
			"2012-sao-paulo-sula"
		],
		["2007-gremio-lib-vice"]
	],
	dudu: [
		[
			"1972-palmeiras",
			"1973-palmeiras",
			"1968-palmeiras-lib-vice"
		],
		[
			"2013-gremio-vice",
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras",
			"2024-palmeiras-vice",
			"2015-palmeiras-cdb",
			"2025-atletico-mg-sula",
			"2026-atletico-mg"
		],
		["1979-vasco-vice"]
	],
	edilson: [[
		"1993-palmeiras",
		"1994-palmeiras",
		"1998-corinthians",
		"1999-corinthians"
	], ["2015-corinthians", "2017-gremio-lib"]],
	edinho: [
		["1988-bahia"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2012-fluminense",
			"2008-internacional-sula"
		],
		["1995-santos-vice"]
	],
	edmilson: [
		["1987-sport"],
		["2002-brazil", "2006-barcelona"],
		["2005-paulista"],
		["2007-gremio-lib-vice"]
	],
	edson: [
		["1978-guarani"],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1985-coritiba"
		],
		["1971-sao-paulo-vice"]
	],
	eduardo: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], ["2024-botafogo"]],
	emerson: [
		["1995-gremio-lib", "1996-gremio"],
		["2001-athletico-pr"],
		["2010-fluminense", "2011-corinthians"],
		["1996-portuguesa-vice"],
		["2011-lille"],
		[
			"2017-roma",
			"2019-chelsea",
			"2021-chelsea"
		]
	],
	"emiliano martinez": [[
		"2020-arsenal",
		"copaamerica-2021-argentina",
		"2022-argentina",
		"copaamerica-2024-argentina",
		"2026-argentina",
		"2026-argentina-wc",
		"2026-aston-villa"
	], [
		"2025-palmeiras-vice",
		"2026-palmeiras",
		"2026-uruguay",
		"2026-palmeiras-lib"
	]],
	erick: [[
		"2019-athletico-pr-cdb",
		"2022-athletico-pr-lib-vice",
		"2026-bahia",
		"2021-athletico-pr-sula"
	], ["2026-vitoria"]],
	everton: [
		["1981-sao-paulo-vice"],
		[
			"2017-gremio-lib",
			"copaamerica-2019-brazil",
			"copaamerica-2021-brazil",
			"2026-flamengo"
		],
		["2018-flamengo-vice", "2017-flamengo-sula"]
	],
	fabiano: [["2001-athletico-pr", "2004-athletico-pr-vice"], ["2016-palmeiras"]],
	fabinho: [
		["1990-corinthians"],
		[
			"1992-flamengo",
			"1996-cruzeiro-cdb",
			"1997-cruzeiro-lib"
		],
		[
			"2004-santos",
			"2006-internacional-lib",
			"2008-fluminense-lib-vice",
			"2007-fluminense-cdb"
		],
		["2023-palmeiras"],
		["1998-cruzeiro-vice"],
		["2002-corinthians-vice", "2009-cruzeiro-lib-vice"],
		[
			"2014-monaco",
			"2017-monaco",
			"2018-monaco",
			"2019-liverpool",
			"2020-liverpool",
			"2022-liverpool",
			"copaamerica-2021-brazil"
		]
	],
	fabio: [
		[
			"2000-vasco",
			"copaamerica-2004-brazil",
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2017-cruzeiro-cdb",
			"2018-cruzeiro-cdb",
			"2023-fluminense-lib",
			"2026-fluminense"
		],
		[
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2011-manchester-united",
			"2023-gremio-vice"
		],
		["2010-goias-sula"]
	],
	fabricio: [
		["1996-portuguesa-vice"],
		[
			"2002-corinthians-vice",
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice"
		],
		["2004-athletico-pr-vice", "2005-athletico-pr-lib-vice"],
		["2009-flamengo"],
		["clubworldcup-2016-kashima-antlers"],
		["2026-red-bull-bragantino"]
	],
	falcao: [[
		"1975-internacional",
		"1976-internacional",
		"1979-internacional",
		"1980-internacional-lib-vice",
		"1982-brazil",
		"1986-sao-paulo",
		"1984-roma"
	], ["2025-athletico-pr-b"]],
	felipe: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2011-vasco-vice"
		],
		["2015-corinthians"],
		["2007-santos-vice"],
		["2010-goias-sula"]
	],
	"felix torres": [["1991-olimpia-lib"], [
		"2025-corinthians-cdb",
		"2026-ecuador",
		"2026-internacional"
	]],
	fernandinho: [[
		"2004-athletico-pr-vice",
		"2005-athletico-pr-lib-vice",
		"2014-man-city",
		"2015-man-city",
		"2018-man-city",
		"2019-man-city",
		"copaamerica-2019-brazil",
		"2020-man-city",
		"2021-man-city",
		"2022-man-city",
		"2022-athletico-pr-lib-vice",
		"2021-manchester-city",
		"2009-shakhtar-donetsk"
	], ["2016-gremio-cdb", "2017-gremio-lib"]],
	fernando: [
		["copaamerica-1959-ecuador-brazil"],
		["1999-juventude"],
		["2000-palmeiras-lib-vice"],
		["2006-flamengo-cdb"],
		[
			"2015-man-city",
			"2011-porto",
			"2020-sevilla",
			"2023-sevilla"
		],
		["2026-red-bull-bragantino"]
	],
	flavio: [
		["1987-sport"],
		["1991-sao-paulo"],
		["2001-athletico-pr"],
		["2004-santos"],
		["1989-sao-paulo-vice", "1990-sao-paulo-vice"]
	],
	gabriel: [
		["1991-bragantino-vice"],
		["2004-santo-andre"],
		["2007-fluminense-cdb", "2008-fluminense-lib-vice"],
		["2013-flamengo-cdb"],
		[
			"2015-palmeiras-cdb",
			"2017-corinthians",
			"2022-internacional-vice"
		],
		["2026-vitoria", "2016-napoli"]
	],
	gaucho: [["1974-vasco", "1979-vasco-vice"], ["1992-flamengo"]],
	gerson: [
		["1985-coritiba"],
		["1990-corinthians"],
		[
			"2019-flamengo",
			"2020-flamengo",
			"2025-flamengo",
			"2017-roma",
			"2022-marseille",
			"2024-flamengo-cdb",
			"2026-cruzeiro"
		],
		["1971-sao-paulo-vice"]
	],
	getulio: [["1962-santos-lib"], [
		"1977-sao-paulo",
		"1981-sao-paulo-vice",
		"1984-fluminense"
	]],
	giba: [["1983-gremio-lib"], ["1987-guarani-vice", "1990-corinthians"]],
	gil: [
		["1985-coritiba"],
		["1988-bahia"],
		["2010-cruzeiro-vice", "2015-corinthians"],
		["2002-corinthians-vice"],
		["2016-chapecoense-sula"]
	],
	gilberto: [["1993-sao-paulo-lib", "1995-santos-vice"], [
		"1998-cruzeiro-vice",
		"2000-vasco",
		"2010-cruzeiro-vice"
	]],
	gilmar: [
		["1962-santos-lib", "1963-santos-lib"],
		[
			"1979-internacional",
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1992-flamengo"
		],
		[
			"1992-sao-paulo-lib",
			"1993-sao-paulo-lib",
			"1994-sao-paulo-lib-vice"
		],
		["1978-palmeiras-vice"],
		["1985-bangu-vice"],
		["1986-guarani-vice", "1987-guarani-vice"]
	],
	gomes: [["1978-guarani", "1985-coritiba"], ["2003-cruzeiro"]],
	guilherme: [
		["1993-sao-paulo-lib"],
		[
			"2012-atletico-mg-vice",
			"2013-atletico-mg-lib",
			"2014-atletico-mg-cdb"
		],
		["1999-atletico-mg-vice", "2002-corinthians-vice"],
		["1984-gremio-lib-vice"],
		[
			"2023-fortaleza-sula",
			"2019-sport-b",
			"2024-santos-b"
		]
	],
	henrique: [
		["2000-vasco"],
		[
			"2010-cruzeiro-vice",
			"2011-santos-lib",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2009-cruzeiro-lib-vice",
			"2017-cruzeiro-cdb",
			"2018-cruzeiro-cdb"
		],
		["1994-corinthians-vice"]
	],
	hugo: [
		[
			"2005-corinthians",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		[
			"2021-goias-b",
			"2025-corinthians-cdb",
			"2026-corinthians"
		],
		["2021-botafogo-b"]
	],
	indio: [
		["1985-coritiba"],
		["1998-corinthians", "1999-corinthians"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2010-internacional-lib",
			"2008-internacional-sula"
		]
	],
	ivan: [
		[
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1991-sao-paulo",
			"1992-sao-paulo-lib"
		],
		["2001-athletico-pr", "2004-athletico-pr-vice"],
		["1979-vasco-vice", "1984-vasco-vice"]
	],
	jailson: [
		["1974-vasco"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib"
		],
		["2017-gremio-lib"]
	],
	jair: [
		[
			"1975-internacional",
			"1976-internacional",
			"1979-internacional",
			"1980-internacional-lib-vice"
		],
		["2021-atletico-mg"],
		["1979-vasco-vice"],
		["1985-bangu-vice"]
	],
	"jean carlos": [["2002-sao-caetano-lib-vice", "2004-santo-andre"], ["2019-nautico-c"]],
	"joao carlos": [
		["1963-santos-lib"],
		["1972-palmeiras", "1973-palmeiras"],
		["1975-internacional", "1979-internacional"],
		["1978-guarani"],
		["1999-corinthians"],
		["1998-cruzeiro-vice"]
	],
	"joao paulo": [
		[
			"copaamerica-1979-brazil",
			"1983-santos-vice",
			"copaamerica-1983-brazil"
		],
		[
			"1986-guarani-vice",
			"1987-guarani-vice",
			"copaamerica-1991-brazil"
		],
		["2011-joinville-c"],
		[
			"2020-santos-lib-vice",
			"2024-santos-b",
			"2026-santos"
		],
		["2020-seattle-sounders-fc"],
		["2009-fluminense-sula"]
	],
	"joao pedro": [
		["1987-sport"],
		["2023-gremio-vice"],
		["2025-corinthians-cdb"],
		["clubworldcup-2025-chelsea"]
	],
	joaozinho: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"copaamerica-1975-brazil",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], ["1983-santos-vice"]],
	jonathan: [
		[
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice",
			"2019-athletico-pr-cdb",
			"2018-athletico-pr-sula"
		],
		["2017-csa-c"],
		["2019-manaus-d"],
		["2021-botafogo-b"],
		["2023-criciuma-b"]
	],
	"jorge rodriguez": [["2023-toluca", "2025-monterrey"], ["1997-santos-laguna"]],
	jorginho: [["2000-vasco"], [
		"2025-flamengo",
		"2025-arsenal",
		"2019-chelsea",
		"2021-chelsea",
		"2023-arsenal",
		"2024-arsenal",
		"2020-italy",
		"2024-italy",
		"2026-flamengo",
		"2016-napoli",
		"2018-napoli"
	]],
	"julio cesar": [
		["1980-flamengo"],
		["1992-flamengo"],
		["2010-fluminense"],
		[
			"2011-corinthians",
			"2012-corinthians-lib",
			"2021-red-bull-bragantino-sula",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		[
			"2008-inter-milan",
			"2009-inter-milan",
			"2011-inter-milan",
			"2010-inter-milan",
			"copaamerica-2004-brazil"
		],
		["2004-bolivar-sula"]
	],
	juninho: [
		["2012-palmeiras-cdb", "2013-palmeiras-b"],
		[
			"2015-tigres-uanl-lib",
			"2012-tigres-uanl",
			"2016-tigres-uanl"
		],
		["2017-palmeiras-vice"],
		["2011-la-galaxy", "2014-la-galaxy"]
	],
	junior: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo",
			"1992-flamengo",
			"1990-flamengo-cdb",
			"copaamerica-1979-brazil",
			"1982-brazil",
			"copaamerica-1983-brazil"
		],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"2002-brazil"
		],
		["1991-bragantino-vice"],
		["1993-vitoria-vice"]
	],
	kleber: [
		[
			"1998-corinthians",
			"1999-corinthians",
			"2002-corinthians-vice",
			"2007-santos-vice",
			"2009-internacional-vice",
			"2010-internacional-lib"
		],
		["2001-athletico-pr"],
		["1999-atletico-mg-vice"],
		[
			"2010-cruzeiro-vice",
			"2013-gremio-vice",
			"2009-cruzeiro-lib-vice",
			"2012-palmeiras-cdb"
		]
	],
	laercio: [["1962-santos-lib", "1963-santos-lib"], ["2020-santos-lib-vice"]],
	leandro: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2002-santos", "2003-santos-vice"],
		["2003-cruzeiro"],
		["2006-sao-paulo", "2007-sao-paulo"],
		["2002-corinthians-vice"]
	],
	leo: [
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2011-santos-lib"
		],
		[
			"2008-gremio-vice",
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro"
		],
		["2022-sao-paulo-sula"]
	],
	leonardo: [
		["1990-sao-paulo-vice", "1991-sao-paulo"],
		["2004-santos"],
		["2011-la-galaxy", "2014-la-galaxy"],
		["2013-ponte-preta-sula"]
	],
	lima: [
		["1962-santos-lib", "1963-santos-lib"],
		["2023-fluminense-lib"],
		["1974-cruzeiro-vice"]
	],
	lino: [
		["1975-internacional", "1976-internacional"],
		["1981-flamengo-lib"],
		["1983-santos-vice"]
	],
	luan: [
		["2013-atletico-mg-lib", "2015-atletico-mg-vice"],
		["2013-cruzeiro"],
		["2017-gremio-lib", "2023-gremio-vice"],
		[
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras"
		]
	],
	luciano: [
		["1995-gremio-lib", "1996-gremio"],
		[
			"2015-corinthians",
			"2022-sao-paulo-sula",
			"2023-sao-paulo-cdb"
		],
		["1986-guarani-vice", "1987-guarani-vice"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	lucio: [[
		"2002-brazil",
		"2002-bayer-leverkusen",
		"2010-inter-milan",
		"2008-bayern-munich",
		"2009-bayern-munich",
		"2011-inter-milan"
	], ["2007-gremio-lib-vice"]],
	"luis carlos": [
		["1974-vasco"],
		["1984-gremio-lib-vice"],
		["1998-palmeiras-cdb"]
	],
	"luis suarez": [
		[
			"1961-barcelona",
			"1964-inter-milan",
			"1965-inter-milan",
			"1967-inter-milan"
		],
		[
			"uruguay-2010",
			"2014-liverpool",
			"2015-barcelona",
			"2023-gremio-vice",
			"2025-inter-miami-cf",
			"copaamerica-2011-uruguay"
		],
		["1964-independiente-lib", "1965-independiente-lib"],
		["2026-colombia"]
	],
	luisinho: [
		["1987-sport"],
		[
			"1994-corinthians-vice",
			"1997-vasco",
			"1998-vasco-lib"
		],
		["1980-atletico-mg-vice"]
	],
	"luiz alberto": [
		[
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2007-fluminense-cdb", "2008-fluminense-lib-vice"],
		["2010-guarany-sobral-d"]
	],
	"luiz felipe": [
		["2020-santos-lib-vice"],
		["2025-ponte-preta-c"],
		["2025-marseille"]
	],
	macedo: [["1978-guarani"], [
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1995-santos-vice"
	]],
	madson: [["2010-santos-cdb"], ["2020-santos-lib-vice"]],
	maicon: [[
		"2003-cruzeiro",
		"2008-inter-milan",
		"2009-inter-milan",
		"2011-inter-milan",
		"2014-roma",
		"2015-roma",
		"2010-inter-milan",
		"copaamerica-2004-brazil",
		"copaamerica-2007-brazil"
	], [
		"2017-gremio-lib",
		"2012-sao-paulo-sula",
		"2016-gremio-cdb"
	]],
	marcelo: [
		["1974-vasco"],
		["2005-corinthians"],
		["2023-fluminense-lib"],
		["1977-atletico-mg-vice"],
		["1991-bragantino-vice"],
		["2016-chapecoense-sula"]
	],
	marcio: [
		["1987-sport"],
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["1977-atletico-mg-vice"]
	],
	"marco antonio": [
		["1987-sport"],
		["1995-gremio-lib", "1996-gremio"],
		["2005-sao-paulo-lib"],
		["1979-vasco-vice"],
		["1986-guarani-vice"]
	],
	"marco aurelio": [["1985-coritiba"], ["1989-vasco"]],
	marcos: [["1991-sao-paulo", "1992-sao-paulo-lib"], [
		"1993-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib",
		"2000-palmeiras-lib-vice",
		"1998-palmeiras-cdb",
		"copaamerica-1999-brazil",
		"2002-brazil"
	]],
	mariano: [[
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], [
		"2010-fluminense",
		"2021-atletico-mg",
		"2024-atletico-mg-lib-vice",
		"2009-fluminense-sula"
	]],
	marinho: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2005-corinthians"],
		[
			"2019-santos-vice",
			"2022-flamengo-lib",
			"2020-santos-lib-vice",
			"2023-fortaleza-sula"
		],
		["1977-atletico-mg-vice", "1985-bangu-vice"],
		["2004-athletico-pr-vice"]
	],
	marlon: [
		["2001-sao-caetano-vice", "2002-sao-caetano-lib-vice"],
		["2023-fluminense-lib"],
		["2026-gremio", "2024-cruzeiro-sula"]
	],
	marquinhos: [
		["1988-bahia"],
		["1992-flamengo"],
		["1997-palmeiras-vice"],
		[
			"2012-corinthians-lib",
			"2014-paris-saint-germain",
			"2015-paris-saint-germain",
			"2016-paris-saint-germain",
			"2017-paris-saint-germain",
			"2018-paris-saint-germain",
			"2019-paris-saint-germain",
			"2021-paris-saint-germain",
			"2022-paris-saint-germain",
			"2023-paris-saint-germain",
			"2024-paris-saint-germain",
			"2020-paris-saint-germain",
			"2025-paris-saint-germain",
			"2026-paris-saint-germain",
			"copaamerica-2019-brazil",
			"copaamerica-2021-brazil",
			"2026-brazil"
		]
	],
	matheuzinho: [[
		"2020-flamengo",
		"2021-flamengo-vice",
		"2022-flamengo-lib",
		"2025-corinthians-cdb",
		"2026-corinthians"
	], ["2026-vitoria"]],
	mauricio: [
		["1988-internacional-vice", "1992-internacional-cdb"],
		[
			"1998-corinthians",
			"1999-corinthians",
			"clubworldcup-2000-corinthians"
		],
		[
			"2007-fluminense-cdb",
			"2008-fluminense-lib-vice",
			"2024-athletic-c",
			"2009-fluminense-sula"
		],
		[
			"2022-internacional-vice",
			"2024-palmeiras-vice",
			"2025-palmeiras-vice",
			"2026-palmeiras",
			"2026-palmeiras-lib"
		]
	],
	mauro: [
		["1978-guarani"],
		["1990-corinthians"],
		["1992-flamengo"],
		["2004-santos"],
		["1974-sao-paulo-lib-vice"]
	],
	maycon: [[
		"2017-corinthians",
		"2025-corinthians-cdb",
		"2026-atletico-mg"
	], ["2023-amazonas-c"]],
	michel: [
		["2002-santos", "2003-santos-vice"],
		["2006-internacional-lib"],
		["2017-gremio-lib"]
	],
	miranda: [["1978-guarani"], [
		"2006-sao-paulo",
		"2007-sao-paulo",
		"2008-sao-paulo",
		"2022-sao-paulo-sula",
		"copaamerica-2019-brazil"
	]],
	mirandinha: [[
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice"
	], ["1998-corinthians", "1999-corinthians"]],
	moises: [
		["1974-vasco"],
		["1995-botafogo"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras"
		],
		[
			"2017-corinthians",
			"2020-internacional-vice",
			"2022-internacional-vice"
		],
		["1976-corinthians-vice"]
	],
	morais: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], [
		"2011-corinthians",
		"2008-corinthians-b",
		"2009-corinthians-cdb"
	]],
	murilo: [["1995-gremio-lib", "1996-gremio"], [
		"2022-palmeiras",
		"2023-palmeiras",
		"2024-palmeiras-vice",
		"2025-palmeiras-vice",
		"2026-palmeiras-lib"
	]],
	nei: [
		[
			"1972-palmeiras",
			"1973-palmeiras",
			"1978-palmeiras-vice"
		],
		["1998-corinthians", "1999-corinthians"],
		["2010-internacional-lib"],
		["1981-sao-paulo-vice"],
		["1984-vasco-vice"],
		["1986-guarani-vice", "1987-guarani-vice"],
		["1991-bragantino-vice"]
	],
	nelsinho: [[
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice"
	], [
		"1986-sao-paulo",
		"1989-sao-paulo-vice",
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib"
	]],
	nelson: [["1980-flamengo"], ["1998-vasco-lib"]],
	neto: [
		["1990-corinthians", "copaamerica-1991-brazil"],
		["2005-santa-cruz-b"],
		["2024-anapolis-d"],
		[
			"2025-arsenal",
			"2017-juventus",
			"2016-juventus"
		],
		["2016-chapecoense-sula"]
	],
	osmar: [
		["1968-palmeiras-lib-vice"],
		["1980-atletico-mg-vice"],
		["1988-bahia"],
		["2004-santo-andre"],
		["2005-santa-cruz-b"]
	],
	osvaldo: [[
		"1982-gremio-vice",
		"1983-gremio-lib",
		"1984-gremio-lib-vice"
	], [
		"2014-sao-paulo-vice",
		"2018-fortaleza-b",
		"2023-vitoria-b",
		"2026-vitoria",
		"2012-sao-paulo-sula"
	]],
	pablo: [["2022-athletico-pr-lib-vice", "2018-athletico-pr-sula"], ["2017-corinthians", "2024-botafogo"]],
	palhinha: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1980-atletico-mg-vice",
		"copaamerica-1975-brazil",
		"copaamerica-1979-brazil"
	], [
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1994-sao-paulo-lib-vice",
		"1996-cruzeiro-cdb",
		"1997-cruzeiro-lib"
	]],
	para: [[
		"2004-santo-andre",
		"2010-santos-cdb",
		"2011-santos-lib",
		"2013-gremio-vice",
		"2018-flamengo-vice",
		"2019-flamengo",
		"2019-santos-vice",
		"2020-santos-lib-vice",
		"2017-flamengo-sula"
	], ["2022-mirassol-c"]],
	paulinho: [
		["1985-coritiba"],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"],
		["1982-gremio-vice"],
		["2016-santos-vice"],
		[
			"2025-palmeiras-vice",
			"2024-atletico-mg-lib-vice",
			"2026-palmeiras",
			"2026-palmeiras-lib"
		]
	],
	"paulo cesar": [
		["1974-vasco"],
		["2004-santos"],
		["1979-vasco-vice"],
		["1981-sao-paulo-vice"],
		["1989-sao-paulo-vice"],
		["1998-cruzeiro-vice"]
	],
	"paulo roberto": [
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib",
			"1989-vasco",
			"1994-corinthians-vice"
		],
		["2017-corinthians"],
		["1979-vasco-vice"]
	],
	pedrinho: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2007-santos-vice"
		],
		["1999-palmeiras-lib"],
		["2017-corinthians"],
		["1980-atletico-mg-vice"],
		["2022-athletico-pr-lib-vice", "2021-athletico-pr-sula"],
		["2021-red-bull-bragantino-sula"]
	],
	"pedro henrique": [[
		"2017-corinthians",
		"2022-athletico-pr-lib-vice",
		"2026-red-bull-bragantino",
		"2021-athletico-pr-sula"
	], ["2022-internacional-vice"]],
	"pedro rocha": [[
		"1971-sao-paulo-vice",
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice",
		"1962-penarol-lib",
		"1965-penarol-lib",
		"1960-penarol-lib",
		"1961-penarol-lib",
		"1966-penarol-lib",
		"copaamerica-1967-uruguay"
	], [
		"2017-gremio-lib",
		"2016-gremio-cdb",
		"2021-athletico-pr-sula",
		"2023-fortaleza-sula",
		"2026-coritiba"
	]],
	pena: [["copaamerica-1921-brazil"], ["1999-palmeiras-lib", "2000-palmeiras-lib-vice"]],
	pepe: [["1962-santos-lib", "1963-santos-lib"], ["2020-flamengo", "2023-gremio-vice"]],
	pereira: [
		["1988-bahia"],
		["2002-santos", "2004-santos"],
		["2008-gremio-vice"]
	],
	rafael: [
		["1985-coritiba"],
		["2011-santos-lib"],
		[
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2021-atletico-mg"
		],
		[
			"2016-lyon",
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2013-man-united",
			"2009-manchester-united",
			"2011-manchester-united"
		],
		["2009-fluminense-sula"]
	],
	"rafael marques": [["2012-atletico-mg-vice", "2013-atletico-mg-lib"], ["2016-palmeiras"]],
	rafinha: [
		["2012-fluminense"],
		[
			"2019-flamengo",
			"2010-schalke-04",
			"2015-bayern-munich",
			"2016-bayern-munich",
			"2017-bayern-munich",
			"2018-bayern-munich",
			"2019-bayern-munich",
			"2022-sao-paulo-sula",
			"2012-bayern-munich",
			"2013-bayern-munich",
			"2023-sao-paulo-cdb"
		],
		["2021-paris-saint-germain", "2015-barcelona"]
	],
	ramires: [[
		"2009-cruzeiro-lib-vice",
		"2011-chelsea",
		"2012-chelsea",
		"2013-chelsea",
		"2015-chelsea"
	], ["2015-vila-nova-c"]],
	ramon: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"],
		["2007-gremio-lib-vice"]
	],
	"reece james": [["2016-wigan-athletic"], [
		"2020-england",
		"2021-chelsea",
		"clubworldcup-2025-chelsea",
		"2026-england",
		"2026-england-wc"
	]],
	renan: [
		["2005-sao-paulo-lib"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2010-internacional-lib"
		],
		["2021-palmeiras-lib"]
	],
	renato: [
		["1971-atletico-mg"],
		["1978-guarani"],
		["1988-bahia"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2016-santos-vice"
		],
		["1981-sao-paulo-vice"]
	],
	rene: [
		["1984-fluminense"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2022-internacional-vice"
		],
		["1992-botafogo-vice"]
	],
	"ricardo perez": [["copaamerica-1987-colombia"], ["1996-america-de-cali-lib"]],
	rinaldo: [["1968-palmeiras-lib-vice"], ["1992-sao-paulo-lib"]],
	robert: [
		[
			"1995-santos-vice",
			"1999-atletico-mg-vice",
			"2002-santos"
		],
		["2002-sao-caetano-lib-vice"],
		["2021-aparecidense-d"]
	],
	rodri: [["2006-barcelona"], [
		"2020-man-city",
		"2020-spain",
		"2021-man-city",
		"2022-man-city",
		"2023-man-city",
		"2024-man-city",
		"2024-spain",
		"2026-man-city",
		"2026-spain",
		"2026-spain-wc",
		"2021-manchester-city",
		"2023-manchester-city"
	]],
	rodriguinho: [
		["2001-athletico-pr"],
		["2010-fluminense"],
		["2015-corinthians", "2017-corinthians"]
	],
	roger: [
		["1992-flamengo"],
		[
			"1995-gremio-lib",
			"1996-gremio",
			"2008-fluminense-lib-vice",
			"1994-gremio-cdb",
			"1997-gremio-cdb",
			"2001-gremio-cdb",
			"2007-fluminense-cdb"
		],
		["2005-corinthians", "2010-cruzeiro-vice"],
		["2005-sao-paulo-lib"]
	],
	rogerio: [
		["1979-internacional"],
		["1987-sport"],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"2002-corinthians-vice"
		]
	],
	romulo: [
		["1984-vasco-vice"],
		["1986-sao-paulo"],
		["2008-santo-andre-b"],
		[
			"2011-vasco-vice",
			"2018-flamengo-vice",
			"2017-flamengo-sula"
		],
		["2022-athletico-pr-lib-vice"],
		["2026-tigres-uanl"]
	],
	ronaldo: [
		["1971-atletico-mg"],
		["1972-palmeiras", "1973-palmeiras"],
		["1988-bahia"],
		["1995-santos-vice"],
		["1998-cruzeiro-vice"]
	],
	rubens: [["2024-atletico-mg-lib-vice"]],
	ryan: [["2024-athletic-c"], ["2025-corinthians-cdb"]],
	sandro: [
		["1988-bahia"],
		[
			"2009-internacional-vice",
			"2010-internacional-lib",
			"2008-internacional-sula"
		],
		["1997-palmeiras-vice"]
	],
	serginho: [
		[
			"1973-sao-paulo-vice",
			"1977-sao-paulo",
			"copaamerica-1979-brazil",
			"1981-sao-paulo-vice"
		],
		["1977-atletico-mg-vice", "1980-atletico-mg-vice"],
		[
			"copaamerica-1999-brazil",
			"2003-milan",
			"2005-milan",
			"2007-milan"
		],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2012-atletico-mg-vice"]
	],
	sergio: [
		["copaamerica-1919-brazil"],
		["1971-sao-paulo-vice", "1973-sao-paulo-vice"],
		["1990-flamengo-cdb"],
		["copaamerica-1991-brazil"],
		[
			"1993-palmeiras",
			"1994-palmeiras",
			"1999-palmeiras-lib",
			"2000-palmeiras-lib-vice"
		]
	],
	"sergio arias": [["1964-nacional-lib"], ["2010-guadalajara-lib"]],
	"sergio martinez": [["1982-cobreloa-lib"], [
		"copaamerica-1989-uruguay",
		"copaamerica-1995-uruguay",
		"1998-boca-juniors"
	]],
	servilio: [
		["copaamerica-1945-brazil"],
		["copaamerica-1959-ecuador-brazil"],
		["1968-palmeiras-lib-vice"]
	],
	silva: [["1974-sao-paulo-lib-vice"], [
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib"
	]],
	souza: [
		["2001-athletico-pr"],
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		["2013-cruzeiro"],
		["1994-corinthians-vice"],
		["2008-gremio-vice"],
		["2013-gremio-vice", "2014-sao-paulo-vice"]
	],
	toninho: [
		["1978-palmeiras-vice"],
		["copaamerica-1979-brazil", "1980-flamengo"],
		["1980-internacional-lib-vice"],
		["1993-cruzeiro-cdb"],
		["2013-botafogo-pb-d"],
		["1971-america"]
	],
	tupazinho: [["1968-palmeiras-lib-vice"], [
		"1990-corinthians",
		"1994-corinthians-vice",
		"1995-corinthians-cdb"
	]],
	tuta: [["2007-gremio-lib-vice"], ["2022-eintracht-frankfurt"]],
	valber: [[
		"1992-botafogo-vice",
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1994-sao-paulo-lib-vice",
		"1997-vasco",
		"1998-vasco-lib"
	], ["2013-sampaio-correa-c"]],
	valdir: [
		["1961-palmeiras-lib-vice", "1968-palmeiras-lib-vice"],
		["1975-internacional"],
		["copaamerica-1991-brazil", "1998-cruzeiro-vice"],
		["2009-guarani-b"]
	],
	vanderlei: [
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib",
			"1977-cruzeiro-lib-vice"
		],
		["1991-criciuma"],
		[
			"2010-coritiba-b",
			"2016-santos-vice",
			"2019-santos-vice"
		],
		["2015-river-pi-d"]
	],
	vicente: [["1981-gremio"], ["1985-coritiba"]],
	"victor munoz": [["1984-spain", "1986-barcelona"], ["2026-spain", "2026-spain-wc"]],
	vitinho: [
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2025-corinthians-cdb",
			"2026-corinthians"
		],
		["2024-botafogo"],
		[
			"2022-athletico-pr-lib-vice",
			"2019-athletico-pr-cdb",
			"2026-internacional"
		]
	],
	vitor: [
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib"
		],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		[
			"1991-sao-paulo",
			"1992-sao-paulo-lib",
			"1993-sao-paulo-lib",
			"1998-vasco-lib",
			"1994-sao-paulo-lib-vice",
			"1995-corinthians-cdb",
			"1996-cruzeiro-cdb",
			"1997-cruzeiro-lib",
			"1998-cruzeiro-vice"
		]
	],
	wagner: [
		["1994-palmeiras", "1997-palmeiras-vice"],
		["1995-botafogo"],
		["2012-fluminense", "2009-cruzeiro-lib-vice"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	wallace: [["2011-corinthians", "2012-corinthians-lib"], ["2012-fluminense"]],
	walter: [["2009-internacional-vice", "2010-internacional-lib"], ["2015-corinthians", "2017-corinthians"]],
	washington: [["1984-fluminense"], [
		"2004-athletico-pr-vice",
		"2010-fluminense",
		"2008-fluminense-lib-vice"
	]],
	wellington: [["2002-santos"], [
		"2008-sao-paulo",
		"2014-sao-paulo-vice",
		"2012-sao-paulo-sula",
		"2018-athletico-pr-sula",
		"2019-athletico-pr-cdb"
	]],
	wesley: [
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras"
		],
		["2025-flamengo"],
		["2007-santos-vice"],
		["2024-cruzeiro-sula"]
	],
	william: [
		["1989-vasco"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2013-ponte-preta-sula",
			"2009-avai-guest"
		],
		["1992-botafogo-vice"],
		[
			"2007-gremio-lib-vice",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		["2024-cruzeiro-sula", "2026-cruzeiro"]
	],
	wilson: [["1990-corinthians", "1994-corinthians-vice"], ["2005-internacional-vice", "2006-internacional-lib"]],
	zanata: [["1974-vasco"], ["1988-bahia"]],
	"ze carlos": [
		["1972-palmeiras", "1973-palmeiras"],
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib",
			"1977-cruzeiro-lib-vice",
			"1978-guarani"
		],
		["1985-coritiba"],
		["1988-bahia"],
		["1973-sao-paulo-vice", "1974-sao-paulo-lib-vice"],
		["2009-cruzeiro-lib-vice"]
	],
	"ze maria": [
		["1971-atletico-mg"],
		["1976-internacional"],
		["1976-corinthians-vice"],
		["1996-portuguesa-vice"]
	],
	"ze roberto": [["2009-flamengo"], [
		"1996-portuguesa-vice",
		"2007-santos-vice",
		"2013-gremio-vice",
		"2016-palmeiras",
		"2008-bayern-munich",
		"2009-bayern-munich",
		"2002-bayer-leverkusen",
		"1998-brazil",
		"copaamerica-1997-brazil",
		"copaamerica-1999-brazil",
		"2015-palmeiras-cdb"
	]],
	zequinha: [
		["1961-palmeiras-lib-vice", "1962-brazil"],
		["1972-botafogo-vice", "1977-sao-paulo"],
		["copaamerica-1959-ecuador-brazil"]
	],
	zico: [[
		"1980-flamengo",
		"1981-flamengo-lib",
		"1982-flamengo",
		"1983-flamengo"
	], ["1987-sport"]]
};
var homonyms_default$1 = {
	adaozinho: [
		["1950-brazil"],
		["1976-corinthians-vice"],
		["1992-internacional-cdb"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	ademir: [
		["1974-vasco"],
		["1983-gremio-lib"],
		["1974-sao-paulo-lib-vice"]
	],
	adilson: [
		[
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1991-sao-paulo",
			"1992-sao-paulo-lib"
		],
		["1995-gremio-lib", "1996-gremio"],
		["1980-internacional-lib-vice"]
	],
	adriano: [
		["1978-guarani"],
		["1992-flamengo"],
		["2001-athletico-pr"],
		[
			"2009-flamengo",
			"2011-corinthians",
			"2008-inter-milan"
		],
		["2011-santos-lib", "2013-gremio-vice"]
	],
	ailton: [
		["1990-flamengo-cdb", "1996-gremio"],
		[
			"1997-cruzeiro-lib",
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2005-pumas-unam-sula"]
	],
	alan: [[
		"2008-fluminense-lib-vice",
		"2010-fluminense",
		"2009-fluminense-sula"
	], ["2015-londrina-c"]],
	"alan franco": [[
		"2019-independiente-del-valle-lib",
		"2024-atletico-mg-lib-vice",
		"2026-atletico-mg",
		"2026-ecuador",
		"2025-atletico-mg-sula"
	], ["2023-sao-paulo-cdb", "2017-independiente-sula"]],
	"alejandro silva": [["1973-colo-colo-lib"], ["2013-olimpia-lib", "2017-lanus-lib"]],
	alex: [
		["1995-botafogo"],
		["1998-vasco-lib"],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2003-cruzeiro",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"copaamerica-1999-brazil",
			"copaamerica-2004-brazil"
		],
		[
			"2002-santos",
			"2003-santos-vice",
			"2012-paris-saint-germain",
			"2013-paris-saint-germain",
			"2014-paris-saint-germain",
			"2015-paris-saint-germain",
			"2008-chelsea",
			"2009-chelsea",
			"2010-chelsea",
			"2011-chelsea"
		],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2011-corinthians",
			"2012-corinthians-lib",
			"2008-internacional-sula"
		]
	],
	alexandre: [["1978-guarani"], ["1991-sao-paulo", "1992-sao-paulo-lib"]],
	alisson: [
		[
			"2014-cruzeiro",
			"2017-cruzeiro-cdb",
			"2023-sao-paulo-cdb",
			"2022-sao-paulo-sula"
		],
		[
			"2019-liverpool",
			"copaamerica-2019-brazil",
			"2020-liverpool",
			"copaamerica-2021-brazil",
			"2022-liverpool",
			"2025-liverpool",
			"2026-brazil",
			"2017-roma"
		],
		["2024-atletico-mg-lib-vice"]
	],
	allan: [
		["2021-atletico-mg", "2025-flamengo"],
		[
			"2011-vasco-vice",
			"2024-botafogo",
			"2016-napoli",
			"2018-napoli",
			"2019-napoli",
			"2026-botafogo"
		],
		["2025-palmeiras-vice", "2026-palmeiras-lib"]
	],
	almir: [["1963-santos-lib"], ["1981-sao-paulo-vice", "1985-coritiba"]],
	amaral: [
		["1978-guarani"],
		[
			"1993-palmeiras",
			"1994-palmeiras",
			"1997-palmeiras-vice",
			"1998-corinthians",
			"1999-corinthians"
		],
		["2010-goias-sula", "2015-palmeiras-cdb"]
	],
	anderson: [
		["2002-corinthians-vice", "2009-cruzeiro-lib-vice"],
		[
			"2005-gremio-b",
			"copaamerica-2007-brazil",
			"2008-man-united",
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2013-man-united",
			"2008-manchester-united",
			"2009-manchester-united",
			"2011-manchester-united"
		],
		["2012-fluminense"],
		["2022-athletico-pr-lib-vice", "2024-cruzeiro-sula"]
	],
	andre: [
		["1985-coritiba"],
		["2023-fluminense-lib"],
		["2012-atletico-mg-vice"]
	],
	"andre luis": [
		["1980-internacional-lib-vice"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos"
		],
		["2026-mirassol"]
	],
	"andre luiz": [
		["1993-sao-paulo-lib", "1994-sao-paulo-lib-vice"],
		["2009-sao-raimundo-pa-d"],
		["2013-palmeiras-b"]
	],
	andrey: [["2009-cruzeiro-lib-vice"], ["2017-parana-b"]],
	"antonio carlos": [[
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-palmeiras",
		"1994-palmeiras",
		"2007-santos-vice"
	], ["2018-palmeiras"]],
	arlindo: [["copaamerica-1919-brazil"], [
		"1971-sao-paulo-vice",
		"1973-sao-paulo-vice",
		"1974-sao-paulo-lib-vice"
	]],
	artur: [
		["2003-cruzeiro"],
		[
			"2023-palmeiras",
			"2021-red-bull-bragantino-sula",
			"2026-sao-paulo"
		],
		["2020-columbus-crew"],
		["2013-ponte-preta-sula", "2012-palmeiras-cdb"]
	],
	basilio: [
		["1976-corinthians-vice"],
		["2000-palmeiras-lib-vice", "2004-santos"],
		["2010-abc-c"]
	],
	batista: [["1963-santos-lib"], [
		"1975-internacional",
		"1976-internacional",
		"1979-internacional",
		"1982-gremio-vice",
		"1980-internacional-lib-vice",
		"copaamerica-1979-brazil",
		"1982-brazil"
	]],
	bento: [["1990-benfica"], ["2022-athletico-pr-lib-vice", "2021-athletico-pr-sula"]],
	bernardo: [
		[
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1991-sao-paulo",
			"1995-corinthians-cdb"
		],
		["2009-cruzeiro-lib-vice", "2011-vasco-vice"],
		["2017-rb-leipzig"]
	],
	betao: [
		["1987-sport"],
		["2005-corinthians"],
		["1983-santos-vice"]
	],
	beto: [
		["1971-atletico-mg"],
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib"
		],
		["1995-botafogo"]
	],
	bobo: [["1988-bahia", "1989-sao-paulo-vice"], ["2005-corinthians"]],
	bruno: [["2009-flamengo"], ["2012-fluminense"]],
	"bruno henrique": [[
		"2015-corinthians",
		"2017-palmeiras-vice",
		"2018-palmeiras"
	], [
		"2019-flamengo",
		"2020-flamengo",
		"2021-flamengo-vice",
		"2022-flamengo-lib",
		"2025-flamengo"
	]],
	capitao: [
		["1978-guarani"],
		["1986-sao-paulo"],
		["1996-portuguesa-vice"]
	],
	careca: [["1971-atletico-mg"], ["1978-guarani", "1986-sao-paulo"]],
	"carlos alberto": [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1983-flamengo"
		],
		[
			"2005-corinthians",
			"2008-sao-paulo",
			"2008-werder-bremen",
			"2004-porto",
			"2007-fluminense-cdb",
			"2009-vasco-b"
		],
		["2010-goias-sula"]
	],
	"carlos eduardo": [["2007-gremio-lib-vice", "2013-flamengo-cdb"], ["2026-mirassol", "2009-fluminense-sula"]],
	"carlos fernandez": [["1962-penarol-lib"], ["2014-sevilla"]],
	"carlos miguel": [[
		"1994-gremio-cdb",
		"1995-gremio-lib",
		"1996-gremio",
		"1997-gremio-cdb"
	], [
		"2025-palmeiras-vice",
		"2026-palmeiras",
		"2026-palmeiras-lib"
	]],
	"carlos perez": [["1965-penarol-lib"], ["2001-cruz-azul-lib"]],
	casemiro: [[
		"1981-gremio",
		"1982-gremio-vice",
		"1983-gremio-lib",
		"1984-gremio-lib-vice",
		"1988-internacional-vice"
	], [
		"copaamerica-2019-brazil",
		"copaamerica-2021-brazil",
		"2024-man-united",
		"2026-brazil",
		"2014-real-madrid",
		"2016-real-madrid",
		"2017-real-madrid",
		"2018-real-madrid",
		"2022-real-madrid"
	]],
	cassio: [
		["1989-vasco"],
		[
			"2012-corinthians-lib",
			"2015-corinthians",
			"2017-corinthians",
			"2024-cruzeiro-sula",
			"2026-cruzeiro",
			"copaamerica-2019-brazil"
		],
		["2009-fluminense-sula"]
	],
	cesar: [
		["1983-gremio-lib"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2017-flamengo-sula"
		],
		["2000-sao-caetano-vice", "2008-inter-milan"],
		["2013-ponte-preta-sula"]
	],
	"cesar sampaio": [[
		"1993-palmeiras",
		"1994-palmeiras",
		"copaamerica-1995-brazil",
		"copaamerica-1997-brazil",
		"1998-brazil",
		"1998-palmeiras-cdb",
		"1999-palmeiras-lib",
		"2000-palmeiras-lib-vice"
	], ["2023-ferroviario-d"]],
	charles: [
		["1988-bahia"],
		["2011-santos-lib"],
		[
			"2025-corinthians-cdb",
			"2019-sport-b",
			"2026-corinthians"
		]
	],
	chicao: [
		[
			"1973-sao-paulo-vice",
			"1977-sao-paulo",
			"1980-atletico-mg-vice",
			"1974-sao-paulo-lib-vice",
			"copaamerica-1979-brazil"
		],
		[
			"2011-corinthians",
			"2012-corinthians-lib",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		["1992-botafogo-vice"]
	],
	china: [
		["1968-palmeiras-lib-vice"],
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib",
			"copaamerica-1983-brazil",
			"1984-gremio-lib-vice",
			"1984-vasco-vice"
		],
		["1993-vitoria-vice"],
		["2007-coritiba-b"]
	],
	claudinho: [
		["1978-guarani"],
		["1983-gremio-lib"],
		["1993-vitoria-vice"]
	],
	claudio: [
		["1974-vasco"],
		["1987-sport"],
		[
			"1992-flamengo",
			"1993-palmeiras",
			"1994-palmeiras"
		],
		["1995-botafogo"]
	],
	cleber: [["1987-sport"], [
		"1993-palmeiras",
		"1994-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib"
	]],
	dagoberto: [["1990-corinthians"], [
		"2004-athletico-pr-vice",
		"2007-sao-paulo",
		"2008-sao-paulo",
		"2013-cruzeiro",
		"2014-cruzeiro"
	]],
	daniel: [
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2022-internacional-vice"],
		["2022-mirassol-c"]
	],
	danilo: [
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2011-corinthians",
			"2012-corinthians-lib",
			"2015-corinthians"
		],
		[
			"2011-santos-lib",
			"2025-flamengo",
			"2026-flamengo",
			"2026-brazil",
			"2020-juventus",
			"2016-real-madrid",
			"2017-real-madrid",
			"2018-man-city",
			"2019-man-city",
			"copaamerica-2021-brazil"
		],
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2026-botafogo"
		],
		["2016-chapecoense-sula"]
	],
	dida: [["1985-coritiba"], [
		"1993-vitoria-vice",
		"1998-cruzeiro-vice",
		"1999-corinthians",
		"2013-gremio-vice"
	]],
	diego: [
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"copaamerica-2004-brazil",
			"copaamerica-2007-brazil",
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2014-atletico-madrid",
			"2012-atletico-madrid",
			"2008-werder-bremen",
			"2017-flamengo-sula"
		],
		[
			"2004-athletico-pr-vice",
			"2005-athletico-pr-lib-vice",
			"2008-fluminense-lib-vice"
		],
		["2006-flamengo-cdb"],
		["2009-corinthians-cdb"]
	],
	"diego souza": [[
		"2006-flamengo-cdb",
		"2007-gremio-lib-vice",
		"2011-vasco-vice",
		"2022-gremio-b"
	], ["2011-portuguesa-b"]],
	dodo: [
		["2004-santo-andre"],
		["2008-fluminense-lib-vice"],
		["2021-atletico-mg", "2014-roma"]
	],
	douglas: [
		["2002-santos"],
		[
			"2012-corinthians-lib",
			"2008-corinthians-b",
			"2009-corinthians-cdb",
			"2016-gremio-cdb"
		],
		[
			"2014-sao-paulo-vice",
			"2010-goias-sula",
			"2012-sao-paulo-sula"
		],
		["2007-gremio-lib-vice"]
	],
	dudu: [
		[
			"1972-palmeiras",
			"1973-palmeiras",
			"1968-palmeiras-lib-vice"
		],
		[
			"2013-gremio-vice",
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras",
			"2024-palmeiras-vice",
			"2015-palmeiras-cdb",
			"2025-atletico-mg-sula",
			"2026-atletico-mg"
		],
		["1979-vasco-vice"]
	],
	edilson: [[
		"1993-palmeiras",
		"1994-palmeiras",
		"1998-corinthians",
		"1999-corinthians"
	], ["2015-corinthians", "2017-gremio-lib"]],
	edinho: [
		["1988-bahia"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2012-fluminense",
			"2008-internacional-sula"
		],
		["1995-santos-vice"]
	],
	edmilson: [
		["1987-sport"],
		["2002-brazil", "2006-barcelona"],
		["2005-paulista"],
		["2007-gremio-lib-vice"]
	],
	edson: [
		["1978-guarani"],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1985-coritiba"
		],
		["1971-sao-paulo-vice"]
	],
	eduardo: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], ["2024-botafogo"]],
	emerson: [
		["1995-gremio-lib", "1996-gremio"],
		["2001-athletico-pr"],
		["2010-fluminense", "2011-corinthians"],
		["1996-portuguesa-vice"],
		["2011-lille"],
		[
			"2017-roma",
			"2019-chelsea",
			"2021-chelsea"
		]
	],
	"emiliano martinez": [[
		"2020-arsenal",
		"copaamerica-2021-argentina",
		"2022-argentina",
		"copaamerica-2024-argentina",
		"2026-argentina",
		"2026-argentina-wc",
		"2026-aston-villa"
	], [
		"2025-palmeiras-vice",
		"2026-palmeiras",
		"2026-uruguay",
		"2026-palmeiras-lib"
	]],
	erick: [[
		"2019-athletico-pr-cdb",
		"2022-athletico-pr-lib-vice",
		"2026-bahia",
		"2021-athletico-pr-sula"
	], ["2026-vitoria"]],
	everton: [
		["1981-sao-paulo-vice"],
		[
			"2017-gremio-lib",
			"copaamerica-2019-brazil",
			"copaamerica-2021-brazil",
			"2026-flamengo"
		],
		["2018-flamengo-vice", "2017-flamengo-sula"]
	],
	fabiano: [["2001-athletico-pr", "2004-athletico-pr-vice"], ["2016-palmeiras"]],
	fabinho: [
		["1990-corinthians"],
		[
			"1992-flamengo",
			"1996-cruzeiro-cdb",
			"1997-cruzeiro-lib"
		],
		[
			"2004-santos",
			"2006-internacional-lib",
			"2008-fluminense-lib-vice",
			"2007-fluminense-cdb"
		],
		["2023-palmeiras"],
		["1998-cruzeiro-vice"],
		["2002-corinthians-vice", "2009-cruzeiro-lib-vice"],
		[
			"2014-monaco",
			"2017-monaco",
			"2018-monaco",
			"2019-liverpool",
			"2020-liverpool",
			"2022-liverpool",
			"copaamerica-2021-brazil"
		]
	],
	fabio: [
		[
			"2000-vasco",
			"copaamerica-2004-brazil",
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2017-cruzeiro-cdb",
			"2018-cruzeiro-cdb",
			"2023-fluminense-lib",
			"2026-fluminense"
		],
		[
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2011-manchester-united",
			"2023-gremio-vice"
		],
		["2010-goias-sula"]
	],
	fabricio: [
		["1996-portuguesa-vice"],
		[
			"2002-corinthians-vice",
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice"
		],
		["2004-athletico-pr-vice", "2005-athletico-pr-lib-vice"],
		["2009-flamengo"],
		["clubworldcup-2016-kashima-antlers"],
		["2026-red-bull-bragantino"]
	],
	falcao: [[
		"1975-internacional",
		"1976-internacional",
		"1979-internacional",
		"1980-internacional-lib-vice",
		"1982-brazil",
		"1986-sao-paulo",
		"1984-roma"
	], ["2025-athletico-pr-b"]],
	felipe: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2011-vasco-vice"
		],
		["2015-corinthians"],
		["2007-santos-vice"],
		["2015-vfl-wolfsburg"],
		["2010-goias-sula"]
	],
	"felix torres": [["1991-olimpia-lib"], [
		"2025-corinthians-cdb",
		"2026-ecuador",
		"2026-internacional"
	]],
	fernandinho: [[
		"2004-athletico-pr-vice",
		"2005-athletico-pr-lib-vice",
		"2014-man-city",
		"2015-man-city",
		"2018-man-city",
		"2019-man-city",
		"copaamerica-2019-brazil",
		"2020-man-city",
		"2021-man-city",
		"2022-man-city",
		"2022-athletico-pr-lib-vice",
		"2021-manchester-city",
		"2009-shakhtar-donetsk"
	], ["2016-gremio-cdb", "2017-gremio-lib"]],
	fernando: [
		["copaamerica-1959-ecuador-brazil"],
		["1999-juventude"],
		["2000-palmeiras-lib-vice"],
		["2006-flamengo-cdb"],
		[
			"2015-man-city",
			"2011-porto",
			"2020-sevilla",
			"2023-sevilla"
		],
		["2026-red-bull-bragantino"]
	],
	flavio: [
		["1987-sport"],
		["1991-sao-paulo"],
		["2001-athletico-pr"],
		["2004-santos"],
		["1989-sao-paulo-vice", "1990-sao-paulo-vice"]
	],
	gabriel: [
		["1991-bragantino-vice"],
		["2004-santo-andre"],
		["2007-fluminense-cdb", "2008-fluminense-lib-vice"],
		["2013-flamengo-cdb"],
		[
			"2015-palmeiras-cdb",
			"2017-corinthians",
			"2022-internacional-vice"
		],
		["2026-vitoria", "2016-napoli"]
	],
	gaucho: [["1974-vasco", "1979-vasco-vice"], ["1992-flamengo"]],
	gerson: [
		["1985-coritiba"],
		["1990-corinthians"],
		[
			"2019-flamengo",
			"2020-flamengo",
			"2025-flamengo",
			"2017-roma",
			"2022-marseille",
			"2024-flamengo-cdb",
			"2026-cruzeiro"
		],
		["1971-sao-paulo-vice"]
	],
	getulio: [["1962-santos-lib"], [
		"1977-sao-paulo",
		"1981-sao-paulo-vice",
		"1984-fluminense"
	]],
	giba: [["1983-gremio-lib"], ["1987-guarani-vice", "1990-corinthians"]],
	gil: [
		["1985-coritiba"],
		["1988-bahia"],
		["2010-cruzeiro-vice", "2015-corinthians"],
		["2002-corinthians-vice"],
		["2016-chapecoense-sula"]
	],
	gilberto: [["1993-sao-paulo-lib", "1995-santos-vice"], [
		"1998-cruzeiro-vice",
		"2000-vasco",
		"2010-cruzeiro-vice"
	]],
	gilmar: [
		["1962-santos-lib", "1963-santos-lib"],
		[
			"1979-internacional",
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1992-flamengo"
		],
		[
			"1992-sao-paulo-lib",
			"1993-sao-paulo-lib",
			"1994-sao-paulo-lib-vice"
		],
		["1978-palmeiras-vice"],
		["1985-bangu-vice"],
		["1986-guarani-vice", "1987-guarani-vice"]
	],
	gomes: [["1978-guarani", "1985-coritiba"], ["2003-cruzeiro"]],
	guilherme: [
		["1993-sao-paulo-lib"],
		[
			"2012-atletico-mg-vice",
			"2013-atletico-mg-lib",
			"2014-atletico-mg-cdb"
		],
		["1999-atletico-mg-vice", "2002-corinthians-vice"],
		["1984-gremio-lib-vice"],
		[
			"2023-fortaleza-sula",
			"2019-sport-b",
			"2024-santos-b"
		]
	],
	henrique: [
		["2000-vasco"],
		[
			"2010-cruzeiro-vice",
			"2011-santos-lib",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2009-cruzeiro-lib-vice",
			"2017-cruzeiro-cdb",
			"2018-cruzeiro-cdb"
		],
		["1994-corinthians-vice"]
	],
	hugo: [
		[
			"2005-corinthians",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		[
			"2021-goias-b",
			"2025-corinthians-cdb",
			"2026-corinthians"
		],
		["2021-botafogo-b"]
	],
	indio: [
		["1985-coritiba"],
		["1998-corinthians", "1999-corinthians"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2010-internacional-lib",
			"2008-internacional-sula"
		]
	],
	ivan: [
		[
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1991-sao-paulo",
			"1992-sao-paulo-lib"
		],
		["2001-athletico-pr", "2004-athletico-pr-vice"],
		["1979-vasco-vice", "1984-vasco-vice"]
	],
	jailson: [
		["1974-vasco"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib"
		],
		["2017-gremio-lib"]
	],
	jair: [
		[
			"1975-internacional",
			"1976-internacional",
			"1979-internacional",
			"1980-internacional-lib-vice"
		],
		["2021-atletico-mg"],
		["1979-vasco-vice"],
		["1985-bangu-vice"]
	],
	"jean carlos": [["2002-sao-caetano-lib-vice", "2004-santo-andre"], ["2019-nautico-c"]],
	"joao carlos": [
		["1963-santos-lib"],
		["1972-palmeiras", "1973-palmeiras"],
		["1975-internacional", "1979-internacional"],
		["1978-guarani"],
		["1999-corinthians"],
		["1998-cruzeiro-vice"]
	],
	"joao paulo": [
		[
			"copaamerica-1979-brazil",
			"1983-santos-vice",
			"copaamerica-1983-brazil"
		],
		[
			"1986-guarani-vice",
			"1987-guarani-vice",
			"copaamerica-1991-brazil"
		],
		["2011-joinville-c"],
		[
			"2020-santos-lib-vice",
			"2024-santos-b",
			"2026-santos"
		],
		["2020-seattle-sounders-fc"],
		["2009-fluminense-sula"]
	],
	"joao pedro": [
		["1987-sport"],
		["2023-gremio-vice"],
		["2025-corinthians-cdb"],
		["clubworldcup-2025-chelsea"]
	],
	joaozinho: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"copaamerica-1975-brazil",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], ["1983-santos-vice"]],
	jonathan: [
		[
			"2009-cruzeiro-lib-vice",
			"2010-cruzeiro-vice",
			"2019-athletico-pr-cdb",
			"2018-athletico-pr-sula"
		],
		["2017-csa-c"],
		["2019-manaus-d"],
		["2021-botafogo-b"],
		["2023-criciuma-b"]
	],
	jorginho: [["2000-vasco"], [
		"2025-flamengo",
		"2025-arsenal",
		"2019-chelsea",
		"2021-chelsea",
		"2023-arsenal",
		"2024-arsenal",
		"2020-italy",
		"2024-italy",
		"2026-flamengo",
		"2016-napoli",
		"2018-napoli"
	]],
	"julio cesar": [
		["1980-flamengo"],
		["1992-flamengo"],
		["2010-fluminense"],
		[
			"2011-corinthians",
			"2012-corinthians-lib",
			"2021-red-bull-bragantino-sula",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		[
			"2008-inter-milan",
			"2009-inter-milan",
			"2011-inter-milan",
			"2010-inter-milan",
			"copaamerica-2004-brazil"
		],
		["2004-bolivar-sula"]
	],
	juninho: [
		["2012-palmeiras-cdb", "2013-palmeiras-b"],
		[
			"2015-tigres-uanl-lib",
			"2012-tigres-uanl",
			"2016-tigres-uanl",
			"2019-tigres-uanl"
		],
		["2017-palmeiras-vice"],
		["2011-la-galaxy", "2014-la-galaxy"]
	],
	junior: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo",
			"1992-flamengo",
			"1990-flamengo-cdb",
			"copaamerica-1979-brazil",
			"1982-brazil",
			"copaamerica-1983-brazil"
		],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"2002-brazil"
		],
		["1991-bragantino-vice"],
		["1993-vitoria-vice"]
	],
	kleber: [
		[
			"1998-corinthians",
			"1999-corinthians",
			"2002-corinthians-vice",
			"2007-santos-vice",
			"2009-internacional-vice",
			"2010-internacional-lib"
		],
		["2001-athletico-pr"],
		["1999-atletico-mg-vice"],
		[
			"2010-cruzeiro-vice",
			"2013-gremio-vice",
			"2009-cruzeiro-lib-vice",
			"2012-palmeiras-cdb"
		]
	],
	laercio: [["1962-santos-lib", "1963-santos-lib"], ["2020-santos-lib-vice"]],
	leandro: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2002-santos", "2003-santos-vice"],
		["2003-cruzeiro"],
		["2006-sao-paulo", "2007-sao-paulo"],
		["2002-corinthians-vice"]
	],
	leo: [
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2011-santos-lib"
		],
		[
			"2008-gremio-vice",
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro"
		],
		["2022-sao-paulo-sula"]
	],
	leonardo: [
		["1990-sao-paulo-vice", "1991-sao-paulo"],
		["2004-santos"],
		["2011-la-galaxy", "2014-la-galaxy"],
		["2013-ponte-preta-sula"]
	],
	lima: [
		["1962-santos-lib", "1963-santos-lib"],
		["2023-fluminense-lib"],
		["1974-cruzeiro-vice"]
	],
	lino: [
		["1975-internacional", "1976-internacional"],
		["1981-flamengo-lib"],
		["1983-santos-vice"]
	],
	luan: [
		["2013-atletico-mg-lib", "2015-atletico-mg-vice"],
		["2013-cruzeiro"],
		["2017-gremio-lib", "2023-gremio-vice"],
		[
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras"
		]
	],
	luciano: [
		["1995-gremio-lib", "1996-gremio"],
		[
			"2015-corinthians",
			"2022-sao-paulo-sula",
			"2023-sao-paulo-cdb"
		],
		["1986-guarani-vice", "1987-guarani-vice"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	lucio: [[
		"2002-brazil",
		"2002-bayer-leverkusen",
		"2010-inter-milan",
		"2008-bayern-munich",
		"2009-bayern-munich",
		"2011-inter-milan"
	], ["2007-gremio-lib-vice"]],
	"luis carlos": [
		["1974-vasco"],
		["1984-gremio-lib-vice"],
		["1998-palmeiras-cdb"]
	],
	"luis suarez": [
		[
			"1961-barcelona",
			"1964-inter-milan",
			"1965-inter-milan",
			"1967-inter-milan"
		],
		[
			"uruguay-2010",
			"2014-liverpool",
			"2015-barcelona",
			"2023-gremio-vice",
			"2025-inter-miami-cf",
			"copaamerica-2011-uruguay"
		],
		["1964-independiente-lib", "1965-independiente-lib"],
		["2026-colombia"]
	],
	luisinho: [
		["1987-sport"],
		[
			"1994-corinthians-vice",
			"1997-vasco",
			"1998-vasco-lib"
		],
		["1980-atletico-mg-vice"]
	],
	"luiz alberto": [
		[
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2007-fluminense-cdb", "2008-fluminense-lib-vice"],
		["2010-guarany-sobral-d"]
	],
	"luiz felipe": [
		["2020-santos-lib-vice"],
		["2025-ponte-preta-c"],
		["2025-marseille"]
	],
	macedo: [["1978-guarani"], [
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1995-santos-vice"
	]],
	madson: [["2010-santos-cdb"], ["2020-santos-lib-vice"]],
	maicon: [[
		"2003-cruzeiro",
		"2008-inter-milan",
		"2009-inter-milan",
		"2011-inter-milan",
		"2014-roma",
		"2015-roma",
		"2010-inter-milan",
		"copaamerica-2004-brazil",
		"copaamerica-2007-brazil"
	], [
		"2017-gremio-lib",
		"2012-sao-paulo-sula",
		"2016-gremio-cdb"
	]],
	marcelo: [
		["1974-vasco"],
		["2005-corinthians"],
		["2023-fluminense-lib"],
		["1977-atletico-mg-vice"],
		["1991-bragantino-vice"],
		["2016-chapecoense-sula"]
	],
	marcio: [
		["1987-sport"],
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["1977-atletico-mg-vice"]
	],
	"marco antonio": [
		["1987-sport"],
		["1995-gremio-lib", "1996-gremio"],
		["2005-sao-paulo-lib"],
		["1979-vasco-vice"],
		["1986-guarani-vice"]
	],
	"marco aurelio": [["1985-coritiba"], ["1989-vasco"]],
	marcos: [["1991-sao-paulo", "1992-sao-paulo-lib"], [
		"1993-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib",
		"2000-palmeiras-lib-vice",
		"1998-palmeiras-cdb",
		"copaamerica-1999-brazil",
		"2002-brazil"
	]],
	mariano: [[
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], [
		"2010-fluminense",
		"2021-atletico-mg",
		"2024-atletico-mg-lib-vice",
		"2009-fluminense-sula"
	]],
	marinho: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2005-corinthians"],
		[
			"2019-santos-vice",
			"2022-flamengo-lib",
			"2020-santos-lib-vice",
			"2023-fortaleza-sula"
		],
		["1977-atletico-mg-vice", "1985-bangu-vice"],
		["2004-athletico-pr-vice"]
	],
	marlon: [
		["2001-sao-caetano-vice", "2002-sao-caetano-lib-vice"],
		["2023-fluminense-lib"],
		["2026-gremio", "2024-cruzeiro-sula"]
	],
	marquinhos: [
		["1988-bahia"],
		["1992-flamengo"],
		["1997-palmeiras-vice"],
		[
			"2012-corinthians-lib",
			"2014-paris-saint-germain",
			"2015-paris-saint-germain",
			"2016-paris-saint-germain",
			"2017-paris-saint-germain",
			"2018-paris-saint-germain",
			"2019-paris-saint-germain",
			"2021-paris-saint-germain",
			"2022-paris-saint-germain",
			"2023-paris-saint-germain",
			"2024-paris-saint-germain",
			"2020-paris-saint-germain",
			"2025-paris-saint-germain",
			"2026-paris-saint-germain",
			"copaamerica-2019-brazil",
			"copaamerica-2021-brazil",
			"2026-brazil"
		]
	],
	matheuzinho: [[
		"2020-flamengo",
		"2021-flamengo-vice",
		"2022-flamengo-lib",
		"2025-corinthians-cdb",
		"2026-corinthians"
	], ["2026-vitoria"]],
	mauricio: [
		["1988-internacional-vice", "1992-internacional-cdb"],
		[
			"1998-corinthians",
			"1999-corinthians",
			"clubworldcup-2000-corinthians"
		],
		[
			"2007-fluminense-cdb",
			"2008-fluminense-lib-vice",
			"2024-athletic-c",
			"2009-fluminense-sula"
		],
		[
			"2022-internacional-vice",
			"2024-palmeiras-vice",
			"2025-palmeiras-vice",
			"2026-palmeiras",
			"2026-palmeiras-lib"
		]
	],
	mauro: [
		["1978-guarani"],
		["1990-corinthians"],
		["1992-flamengo"],
		["2004-santos"],
		["1974-sao-paulo-lib-vice"]
	],
	maycon: [[
		"2017-corinthians",
		"2025-corinthians-cdb",
		"2026-atletico-mg"
	], ["2023-amazonas-c"]],
	michel: [
		["2002-santos", "2003-santos-vice"],
		["2006-internacional-lib"],
		["2017-gremio-lib"]
	],
	miranda: [["1978-guarani"], [
		"2006-sao-paulo",
		"2007-sao-paulo",
		"2008-sao-paulo",
		"2022-sao-paulo-sula",
		"copaamerica-2019-brazil"
	]],
	mirandinha: [[
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice"
	], ["1998-corinthians", "1999-corinthians"]],
	moises: [
		["1974-vasco"],
		["1995-botafogo"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras"
		],
		[
			"2017-corinthians",
			"2020-internacional-vice",
			"2022-internacional-vice"
		],
		["1976-corinthians-vice"]
	],
	morais: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1977-cruzeiro-lib-vice"
	], [
		"2011-corinthians",
		"2008-corinthians-b",
		"2009-corinthians-cdb"
	]],
	murilo: [["1995-gremio-lib", "1996-gremio"], [
		"2022-palmeiras",
		"2023-palmeiras",
		"2024-palmeiras-vice",
		"2025-palmeiras-vice",
		"2026-palmeiras-lib"
	]],
	nei: [
		[
			"1972-palmeiras",
			"1973-palmeiras",
			"1978-palmeiras-vice"
		],
		["1998-corinthians", "1999-corinthians"],
		["2010-internacional-lib"],
		["1981-sao-paulo-vice"],
		["1984-vasco-vice"],
		["1986-guarani-vice", "1987-guarani-vice"],
		["1991-bragantino-vice"]
	],
	nelsinho: [[
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice"
	], [
		"1986-sao-paulo",
		"1989-sao-paulo-vice",
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib"
	]],
	nelson: [["1980-flamengo"], ["1998-vasco-lib"]],
	neto: [
		["1990-corinthians", "copaamerica-1991-brazil"],
		["2005-santa-cruz-b"],
		["2024-anapolis-d"],
		[
			"2025-arsenal",
			"2017-juventus",
			"2016-juventus"
		],
		["2016-chapecoense-sula"]
	],
	osmar: [
		["1968-palmeiras-lib-vice"],
		["1980-atletico-mg-vice"],
		["1988-bahia"],
		["2004-santo-andre"],
		["2005-santa-cruz-b"]
	],
	osvaldo: [[
		"1982-gremio-vice",
		"1983-gremio-lib",
		"1984-gremio-lib-vice"
	], [
		"2014-sao-paulo-vice",
		"2018-fortaleza-b",
		"2023-vitoria-b",
		"2026-vitoria",
		"2012-sao-paulo-sula"
	]],
	pablo: [["2022-athletico-pr-lib-vice", "2018-athletico-pr-sula"], ["2017-corinthians", "2024-botafogo"]],
	palhinha: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1980-atletico-mg-vice",
		"copaamerica-1975-brazil",
		"copaamerica-1979-brazil"
	], [
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1994-sao-paulo-lib-vice",
		"1996-cruzeiro-cdb",
		"1997-cruzeiro-lib"
	]],
	para: [[
		"2004-santo-andre",
		"2010-santos-cdb",
		"2011-santos-lib",
		"2013-gremio-vice",
		"2018-flamengo-vice",
		"2019-flamengo",
		"2019-santos-vice",
		"2020-santos-lib-vice",
		"2017-flamengo-sula"
	], ["2022-mirassol-c"]],
	paulinho: [
		["1985-coritiba"],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"],
		["1982-gremio-vice"],
		["2016-santos-vice"],
		[
			"2025-palmeiras-vice",
			"2024-atletico-mg-lib-vice",
			"2026-palmeiras",
			"2026-palmeiras-lib"
		]
	],
	"paulo cesar": [
		["1974-vasco"],
		["2004-santos"],
		["1979-vasco-vice"],
		["1981-sao-paulo-vice"],
		["1989-sao-paulo-vice"],
		["1998-cruzeiro-vice"]
	],
	"paulo roberto": [
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib",
			"1989-vasco",
			"1994-corinthians-vice"
		],
		["2017-corinthians"],
		["1979-vasco-vice"]
	],
	pedrinho: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2007-santos-vice"
		],
		["1999-palmeiras-lib"],
		["2017-corinthians"],
		["1980-atletico-mg-vice"],
		["2022-athletico-pr-lib-vice", "2021-athletico-pr-sula"],
		["2021-red-bull-bragantino-sula"]
	],
	"pedro henrique": [[
		"2017-corinthians",
		"2022-athletico-pr-lib-vice",
		"2026-red-bull-bragantino",
		"2021-athletico-pr-sula"
	], ["2022-internacional-vice"]],
	"pedro rocha": [[
		"1971-sao-paulo-vice",
		"1973-sao-paulo-vice",
		"1977-sao-paulo",
		"1974-sao-paulo-lib-vice",
		"1962-penarol-lib",
		"1965-penarol-lib",
		"1960-penarol-lib",
		"1961-penarol-lib",
		"1966-penarol-lib",
		"copaamerica-1967-uruguay"
	], [
		"2017-gremio-lib",
		"2016-gremio-cdb",
		"2021-athletico-pr-sula",
		"2023-fortaleza-sula",
		"2026-coritiba"
	]],
	pena: [["copaamerica-1921-brazil"], ["1999-palmeiras-lib", "2000-palmeiras-lib-vice"]],
	pepe: [["1962-santos-lib", "1963-santos-lib"], ["2020-flamengo", "2023-gremio-vice"]],
	pereira: [
		["1988-bahia"],
		["2002-santos", "2004-santos"],
		["2008-gremio-vice"]
	],
	rafael: [
		["1985-coritiba"],
		[
			"2011-santos-lib",
			"2016-napoli",
			"2018-napoli"
		],
		[
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2021-atletico-mg"
		],
		[
			"2016-lyon",
			"2009-man-united",
			"2010-man-united",
			"2011-man-united",
			"2012-man-united",
			"2013-man-united",
			"2009-manchester-united",
			"2011-manchester-united"
		],
		["2009-fluminense-sula"]
	],
	"rafael marques": [["2012-atletico-mg-vice", "2013-atletico-mg-lib"], ["2016-palmeiras"]],
	rafinha: [
		["2012-fluminense"],
		[
			"2019-flamengo",
			"2010-schalke-04",
			"2015-bayern-munich",
			"2016-bayern-munich",
			"2017-bayern-munich",
			"2018-bayern-munich",
			"2019-bayern-munich",
			"2022-sao-paulo-sula",
			"2012-bayern-munich",
			"2013-bayern-munich",
			"2023-sao-paulo-cdb"
		],
		["2021-paris-saint-germain", "2015-barcelona"]
	],
	ramires: [[
		"2009-cruzeiro-lib-vice",
		"2011-chelsea",
		"2012-chelsea",
		"2013-chelsea",
		"2015-chelsea"
	], ["2015-vila-nova-c"]],
	ramon: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"],
		["2007-gremio-lib-vice"]
	],
	"reece james": [["2016-wigan-athletic"], [
		"2020-england",
		"2021-chelsea",
		"clubworldcup-2025-chelsea",
		"2026-england",
		"2026-england-wc"
	]],
	renan: [
		["2005-sao-paulo-lib"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2010-internacional-lib"
		],
		["2021-palmeiras-lib"]
	],
	renato: [
		["1971-atletico-mg"],
		["1978-guarani"],
		["1988-bahia"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2016-santos-vice"
		],
		["1981-sao-paulo-vice"]
	],
	rene: [
		["1984-fluminense"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2022-internacional-vice"
		],
		["1992-botafogo-vice"]
	],
	"ricardo perez": [["copaamerica-1987-colombia"], ["1996-america-de-cali-lib"]],
	rinaldo: [["1968-palmeiras-lib-vice"], ["1992-sao-paulo-lib"]],
	robert: [
		[
			"1995-santos-vice",
			"1999-atletico-mg-vice",
			"2002-santos"
		],
		["2002-sao-caetano-lib-vice"],
		["2021-aparecidense-d"]
	],
	rodri: [["2006-barcelona"], [
		"2020-man-city",
		"2020-spain",
		"2021-man-city",
		"2022-man-city",
		"2023-man-city",
		"2024-man-city",
		"2024-spain",
		"2026-man-city",
		"2026-spain",
		"2026-spain-wc",
		"2021-manchester-city",
		"2023-manchester-city"
	]],
	rodriguinho: [
		["2001-athletico-pr"],
		["2010-fluminense"],
		["2015-corinthians", "2017-corinthians"]
	],
	roger: [
		["1992-flamengo"],
		[
			"1995-gremio-lib",
			"1996-gremio",
			"2008-fluminense-lib-vice",
			"1994-gremio-cdb",
			"1997-gremio-cdb",
			"2001-gremio-cdb",
			"2007-fluminense-cdb"
		],
		["2005-corinthians", "2010-cruzeiro-vice"],
		["2005-sao-paulo-lib"]
	],
	rogerio: [
		["1979-internacional"],
		["1987-sport"],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2000-palmeiras-lib-vice",
			"1998-palmeiras-cdb",
			"2002-corinthians-vice"
		]
	],
	romulo: [
		["1984-vasco-vice"],
		["1986-sao-paulo"],
		["2008-santo-andre-b"],
		[
			"2011-vasco-vice",
			"2018-flamengo-vice",
			"2017-flamengo-sula"
		],
		["2022-athletico-pr-lib-vice"],
		["2026-tigres-uanl"]
	],
	ronaldo: [
		["1971-atletico-mg"],
		["1972-palmeiras", "1973-palmeiras"],
		["1988-bahia"],
		["1995-santos-vice"],
		["1998-cruzeiro-vice"]
	],
	rubens: [["2024-atletico-mg-lib-vice"]],
	ryan: [["2024-athletic-c"], ["2025-corinthians-cdb"]],
	sandro: [
		["1988-bahia"],
		[
			"2009-internacional-vice",
			"2010-internacional-lib",
			"2008-internacional-sula"
		],
		["1997-palmeiras-vice"]
	],
	serginho: [
		[
			"1973-sao-paulo-vice",
			"1977-sao-paulo",
			"copaamerica-1979-brazil",
			"1981-sao-paulo-vice"
		],
		["1977-atletico-mg-vice", "1980-atletico-mg-vice"],
		[
			"copaamerica-1999-brazil",
			"2003-milan",
			"2005-milan",
			"2007-milan"
		],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		],
		["2012-atletico-mg-vice"]
	],
	sergio: [
		["copaamerica-1919-brazil"],
		["1971-sao-paulo-vice", "1973-sao-paulo-vice"],
		["1990-flamengo-cdb"],
		["copaamerica-1991-brazil"],
		[
			"1993-palmeiras",
			"1994-palmeiras",
			"1999-palmeiras-lib",
			"2000-palmeiras-lib-vice"
		]
	],
	"sergio arias": [["1964-nacional-lib"], ["2010-guadalajara-lib"]],
	"sergio martinez": [["1982-cobreloa-lib"], [
		"copaamerica-1989-uruguay",
		"copaamerica-1995-uruguay",
		"1998-boca-juniors"
	]],
	servilio: [
		["copaamerica-1945-brazil"],
		["copaamerica-1959-ecuador-brazil"],
		["1968-palmeiras-lib-vice"]
	],
	silva: [["1974-sao-paulo-lib-vice"], [
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib"
	]],
	souza: [
		["2001-athletico-pr"],
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		["2013-cruzeiro"],
		["1994-corinthians-vice"],
		["2008-gremio-vice"],
		["2013-gremio-vice", "2014-sao-paulo-vice"]
	],
	toninho: [
		["1978-palmeiras-vice"],
		["copaamerica-1979-brazil", "1980-flamengo"],
		["1980-internacional-lib-vice"],
		["1993-cruzeiro-cdb"],
		["2013-botafogo-pb-d"],
		["1971-america"]
	],
	tupazinho: [["1968-palmeiras-lib-vice"], [
		"1990-corinthians",
		"1994-corinthians-vice",
		"1995-corinthians-cdb"
	]],
	tuta: [["2007-gremio-lib-vice"], ["2022-eintracht-frankfurt"]],
	valber: [[
		"1992-botafogo-vice",
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1994-sao-paulo-lib-vice",
		"1997-vasco",
		"1998-vasco-lib"
	], ["2013-sampaio-correa-c"]],
	valdir: [
		["1961-palmeiras-lib-vice", "1968-palmeiras-lib-vice"],
		["1975-internacional"],
		["copaamerica-1991-brazil", "1998-cruzeiro-vice"],
		["2009-guarani-b"]
	],
	vanderlei: [
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib",
			"1977-cruzeiro-lib-vice"
		],
		["1991-criciuma"],
		[
			"2010-coritiba-b",
			"2016-santos-vice",
			"2019-santos-vice"
		],
		["2015-river-pi-d"]
	],
	vicente: [["1981-gremio"], ["1985-coritiba"]],
	"victor munoz": [["1984-spain", "1986-barcelona"], ["2026-spain", "2026-spain-wc"]],
	vitinho: [
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2025-corinthians-cdb",
			"2026-corinthians"
		],
		["2024-botafogo"],
		[
			"2022-athletico-pr-lib-vice",
			"2019-athletico-pr-cdb",
			"2026-internacional"
		]
	],
	vitor: [
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib"
		],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		[
			"1991-sao-paulo",
			"1992-sao-paulo-lib",
			"1993-sao-paulo-lib",
			"1998-vasco-lib",
			"1994-sao-paulo-lib-vice",
			"1995-corinthians-cdb",
			"1996-cruzeiro-cdb",
			"1997-cruzeiro-lib",
			"1998-cruzeiro-vice"
		]
	],
	wagner: [
		["1994-palmeiras", "1997-palmeiras-vice"],
		["1995-botafogo"],
		["2012-fluminense", "2009-cruzeiro-lib-vice"],
		[
			"2000-sao-caetano-vice",
			"2001-sao-caetano-vice",
			"2002-sao-caetano-lib-vice"
		]
	],
	wallace: [
		["2011-corinthians", "2012-corinthians-lib"],
		["2012-fluminense"],
		["2017-monaco"]
	],
	walter: [["2009-internacional-vice", "2010-internacional-lib"], ["2015-corinthians", "2017-corinthians"]],
	washington: [["1984-fluminense"], [
		"2004-athletico-pr-vice",
		"2010-fluminense",
		"2008-fluminense-lib-vice"
	]],
	wellington: [["2002-santos"], [
		"2008-sao-paulo",
		"2014-sao-paulo-vice",
		"2012-sao-paulo-sula",
		"2018-athletico-pr-sula",
		"2019-athletico-pr-cdb"
	]],
	wesley: [
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras"
		],
		["2025-flamengo"],
		["2007-santos-vice"],
		["2024-cruzeiro-sula"]
	],
	william: [
		["1989-vasco"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2013-ponte-preta-sula",
			"2009-avai-guest"
		],
		["1992-botafogo-vice"],
		[
			"2007-gremio-lib-vice",
			"2008-corinthians-b",
			"2009-corinthians-cdb"
		],
		["2024-cruzeiro-sula", "2026-cruzeiro"]
	],
	wilson: [["1990-corinthians", "1994-corinthians-vice"], ["2005-internacional-vice", "2006-internacional-lib"]],
	zanata: [["1974-vasco"], ["1988-bahia"]],
	"ze carlos": [
		["1972-palmeiras", "1973-palmeiras"],
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib",
			"1977-cruzeiro-lib-vice",
			"1978-guarani"
		],
		["1985-coritiba"],
		["1988-bahia"],
		["1973-sao-paulo-vice", "1974-sao-paulo-lib-vice"],
		["2009-cruzeiro-lib-vice"]
	],
	"ze maria": [
		["1971-atletico-mg"],
		["1976-internacional"],
		["1976-corinthians-vice"],
		["1996-portuguesa-vice"]
	],
	"ze roberto": [["2009-flamengo", "2010-schalke-04"], [
		"1996-portuguesa-vice",
		"2007-santos-vice",
		"2013-gremio-vice",
		"2016-palmeiras",
		"2008-bayern-munich",
		"2009-bayern-munich",
		"2002-bayer-leverkusen",
		"1998-brazil",
		"copaamerica-1997-brazil",
		"copaamerica-1999-brazil",
		"2015-palmeiras-cdb"
	]],
	zequinha: [
		["1961-palmeiras-lib-vice", "1962-brazil"],
		["1972-botafogo-vice", "1977-sao-paulo"],
		["copaamerica-1959-ecuador-brazil"]
	],
	zico: [[
		"1980-flamengo",
		"1981-flamengo-lib",
		"1982-flamengo",
		"1983-flamengo"
	], ["1987-sport"]]
};
//#endregion
//#region src/data/playerAliases.json
var playerAliases_default = {
	"2026-brazil": { "danilo santos": {
		"name": "danilo",
		"squadId": "2026-botafogo"
	} },
	"1999-boca-juniors": { "christian traverso": {
		"name": "Cristian Traverso",
		"squadId": "2000-boca-juniors-lib"
	} },
	"2002-river-plate": { "andres d'alessandro": {
		"name": "D'Alessandro",
		"squadId": "2010-internacional-lib"
	} },
	"2015-boca-juniors": { "jonathan calleri": {
		"name": "Calleri",
		"squadId": "2023-sao-paulo-cdb"
	} },
	"2019-racing-club": { "jonatan cristaldo": {
		"name": "Cristaldo",
		"squadId": "2015-palmeiras-cdb"
	} },
	"2005-corinthians": { "tevez": {
		"name": "Carlos Tevez",
		"squadId": "2003-boca-juniors-lib"
	} },
	"2010-internacional-lib": { "abbondanzieri": {
		"name": "Roberto Abbondanzieri",
		"squadId": "2000-boca-juniors-lib"
	} },
	"2024-flamengo-cdb": {
		"rossi": {
			"name": "Agustín Rossi",
			"squadId": "2018-boca-juniors-lib"
		},
		"de la cruz": {
			"name": "Nicolas De La Cruz",
			"squadId": "2025-flamengo"
		}
	},
	"1980-flamengo": { "raul": {
		"name": "Raul Plassmann",
		"squadId": "1977-cruzeiro-lib-vice"
	} },
	"1981-flamengo-lib": { "raul": {
		"name": "Raul Plassmann",
		"squadId": "1977-cruzeiro-lib-vice"
	} },
	"1982-flamengo": { "raul": {
		"name": "Raul Plassmann",
		"squadId": "1977-cruzeiro-lib-vice"
	} },
	"1983-flamengo": { "raul": {
		"name": "Raul Plassmann",
		"squadId": "1977-cruzeiro-lib-vice"
	} },
	"copaamerica-1975-brazil": {
		"raul plassman": {
			"name": "Raul Plassmann",
			"squadId": "1977-cruzeiro-lib-vice"
		},
		"jose morais": {
			"name": "Morais",
			"squadId": "1977-cruzeiro-lib-vice"
		},
		"vanderlei lazaro": {
			"name": "Vanderlei",
			"squadId": "1977-cruzeiro-lib-vice"
		},
		"eduardo amorim": {
			"name": "Eduardo",
			"squadId": "1977-cruzeiro-lib-vice"
		}
	},
	"1971-sao-paulo-vice": { "forlan": {
		"name": "Pablo Forlán",
		"squadId": "1966-penarol-lib"
	} },
	"1973-sao-paulo-vice": { "forlan": {
		"name": "Pablo Forlán",
		"squadId": "1966-penarol-lib"
	} },
	"1974-sao-paulo-lib-vice": { "forlan": {
		"name": "Pablo Forlán",
		"squadId": "1966-penarol-lib"
	} },
	"1976-cruzeiro-lib": { "forlan": {
		"name": "Pablo Forlán",
		"squadId": "1966-penarol-lib"
	} },
	"2018-liverpool": { "andy robertson": {
		"name": "Andrew Robertson",
		"squadId": "2025-liverpool"
	} },
	"2019-liverpool": {
		"andy robertson": {
			"name": "Andrew Robertson",
			"squadId": "2025-liverpool"
		},
		"alisson becker": {
			"name": "Alisson",
			"squadId": "2019-liverpool"
		}
	},
	"2020-liverpool": { "andy robertson": {
		"name": "Andrew Robertson",
		"squadId": "2025-liverpool"
	} },
	"2022-liverpool": {
		"andy robertson": {
			"name": "Andrew Robertson",
			"squadId": "2025-liverpool"
		},
		"alisson becker": {
			"name": "Alisson",
			"squadId": "2022-liverpool"
		}
	},
	"copaamerica-1967-uruguay": {
		"juan mugica": {
			"name": "Juan Mujica",
			"squadId": "1967-nacional-lib"
		},
		"julio montero": {
			"name": "Julio Montero Castillo",
			"squadId": "1967-nacional-lib"
		}
	},
	"1975-internacional": { "figueroa": {
		"name": "Elías Figueroa",
		"squadId": "1970-penarol-lib"
	} },
	"1976-internacional": { "figueroa": {
		"name": "Elías Figueroa",
		"squadId": "1970-penarol-lib"
	} },
	"1957-fiorentina": { "julinho": {
		"name": "Julinho Botelho",
		"squadId": "1961-palmeiras-lib-vice"
	} },
	"copaamerica-1979-brazil": { "paulo roberto falcao": {
		"name": "Falcão",
		"squadId": "1980-internacional-lib-vice"
	} },
	"1981-gremio": { "de leon": {
		"name": "Hugo De León",
		"squadId": "1980-nacional-lib"
	} },
	"1982-gremio-vice": {
		"de leon": {
			"name": "Hugo De León",
			"squadId": "1980-nacional-lib"
		},
		"paulo cesar": {
			"name": "Paulo César Magalhães",
			"squadId": "1983-gremio-lib"
		}
	},
	"1983-gremio-lib": { "de leon": {
		"name": "Hugo De León",
		"squadId": "1980-nacional-lib"
	} },
	"1984-gremio-lib-vice": { "de leon": {
		"name": "Hugo De León",
		"squadId": "1980-nacional-lib"
	} },
	"copaamerica-1987-colombia": { "antony de avila": {
		"name": "Anthony de Ávila",
		"squadId": "1985-america-de-cali-lib"
	} },
	"2000-galatasaray": { "bruno everton quadros": {
		"name": "Bruno Quadros",
		"squadId": "2002-sao-caetano-lib-vice"
	} },
	"2007-gremio-lib-vice": { "everton": {
		"name": "Everton Costa",
		"squadId": "2010-internacional-lib"
	} },
	"copaamerica-2011-uruguay": { "egidio arevalo": {
		"name": "Egidio Arévalo Ríos",
		"squadId": "uruguay-2010"
	} },
	"2022-eintracht-frankfurt": { "rafael borre": {
		"name": "Rafael Santos Borré",
		"squadId": "2019-river-plate-lib"
	} },
	"2019-santos-vice": { "soteldo": {
		"name": "Yeferson Soteldo",
		"squadId": "2026-fluminense"
	} },
	"2020-santos-lib-vice": { "soteldo": {
		"name": "Yeferson Soteldo",
		"squadId": "2026-fluminense"
	} },
	"2026-arsenal": { "gabriel": {
		"name": "Gabriel Magalhaes",
		"squadId": "2026-arsenal"
	} },
	"2026-japan": { "tomiyasu takehiro": {
		"name": "Takehiro Tomiyasu",
		"squadId": "2025-arsenal"
	} },
	"2026-norway": { "martin ødegaard": {
		"name": "Martin Odegaard",
		"squadId": "2026-arsenal"
	} },
	"2024-spain": { "alex grimaldo": {
		"name": "Alejandro Grimaldo",
		"squadId": "2026-spain"
	} },
	"1988-internacional-vice": { "luis carlos martins": {
		"name": "Luís Carlos",
		"squadId": "1984-gremio-lib-vice"
	} },
	"1989-atletico-nacional-lib": { "jose ricardo perez": {
		"name": "Ricardo Pérez",
		"squadId": "copaamerica-1987-colombia"
	} },
	"2003-river-plate": { "andres d'alessandro": {
		"name": "D'Alessandro",
		"squadId": "2010-internacional-lib"
	} },
	"2017-river-plate": { "andres d'alessandro": {
		"name": "D'Alessandro",
		"squadId": "2010-internacional-lib"
	} },
	"copaamerica-2004-argentina": { "andres d'alessandro": {
		"name": "D'Alessandro",
		"squadId": "2010-internacional-lib"
	} },
	"1998-boca-juniors": { "christian traverso": {
		"name": "Cristian Traverso",
		"squadId": "2000-boca-juniors-lib"
	} },
	"2022-sao-paulo-sula": { "jonathan calleri": {
		"name": "Calleri",
		"squadId": "2023-sao-paulo-cdb"
	} },
	"2026-sao-paulo": { "jonathan calleri": {
		"name": "Calleri",
		"squadId": "2023-sao-paulo-cdb"
	} },
	"2024-bayer-leverkusen": { "alex grimaldo": {
		"name": "Alejandro Grimaldo",
		"squadId": "2026-spain"
	} },
	"2025-bayer-leverkusen": { "alex grimaldo": {
		"name": "Alejandro Grimaldo",
		"squadId": "2026-spain"
	} },
	"2019-lille": { "gabriel": {
		"name": "Gabriel Magalhaes",
		"squadId": "2026-arsenal"
	} },
	"2024-palmeiras-vice": { "flaco lopez": {
		"name": "José Manuel López",
		"squadId": "2023-palmeiras"
	} },
	"2025-palmeiras-vice": { "flaco lopez": {
		"name": "José Manuel López",
		"squadId": "2023-palmeiras"
	} }
};
var identity_default$1 = {
	aliases: {
		"1959-eintracht-frankfurt": { "richard kreß": {
			"name": "Richard Kress",
			"squadId": "1960-eintracht-frankfurt"
		} },
		"1969-bayern-munich": { "georg schwarzenbeck": {
			"name": "Hans-Georg Schwarzenbeck",
			"squadId": "1974-west-germany"
		} },
		"1972-bayern-munich": { "georg schwarzenbeck": {
			"name": "Hans-Georg Schwarzenbeck",
			"squadId": "1974-west-germany"
		} },
		"1973-bayern-munich": { "georg schwarzenbeck": {
			"name": "Hans-Georg Schwarzenbeck",
			"squadId": "1974-west-germany"
		} },
		"1974-bayern-munich": {
			"uli hoeness": {
				"name": "Uli Hoeneß",
				"squadId": "1974-west-germany"
			},
			"wilhelm hoffmann": {
				"name": "Willi Hoffmann",
				"squadId": "1972-bayern-munich"
			}
		},
		"1975-bayern-munich": { "uli hoeness": {
			"name": "Uli Hoeneß",
			"squadId": "1974-west-germany"
		} },
		"1975-borussia-monchengladbach": {
			"calle del'haye": {
				"name": "Karl Del'Haye",
				"squadId": "1980-west-germany"
			},
			"frank schafer": {
				"name": "Frank Schaffer",
				"squadId": "1977-borussia-monchengladbach"
			}
		},
		"1976-bayern-munich": { "uli hoeness": {
			"name": "Uli Hoeneß",
			"squadId": "1974-west-germany"
		} },
		"1977-borussia-monchengladbach": { "calle del'haye": {
			"name": "Karl Del'Haye",
			"squadId": "1980-west-germany"
		} },
		"1982-bayern-munich": { "dieter hoeness": {
			"name": "Dieter Hoeneß",
			"squadId": "1986-west-germany"
		} },
		"1987-bayern-munich": {
			"dieter hoeness": {
				"name": "Dieter Hoeneß",
				"squadId": "1986-west-germany"
			},
			"hans-dieter flick": {
				"name": "Hansi Flick",
				"squadId": "1986-bayern-munich"
			}
		},
		"1988-psv-eindhoven": { "soren lerby": {
			"name": "Søren Lerby",
			"squadId": "1984-denmark"
		} },
		"1991-1-fc-kaiserslautern": { "bjarne goldbaek": {
			"name": "Bjarne Goldbæk",
			"squadId": "denmark-1998"
		} },
		"1994-1-fc-kaiserslautern": { "bjarne goldbaek": {
			"name": "Bjarne Goldbæk",
			"squadId": "denmark-1998"
		} },
		"1997-borussia-dortmund": { "karlheinz riedle": {
			"name": "Karl-Heinz Riedle",
			"squadId": "1990-west-germany"
		} },
		"2005-schalke-04": { "hamit altintop": {
			"name": "Hamit Altıntop",
			"squadId": "2008-bayern-munich"
		} },
		"2007-schalke-04": {
			"halil altintop": {
				"name": "Halil Altıntop",
				"squadId": "2010-schalke-04"
			},
			"hamit altintop": {
				"name": "Hamit Altıntop",
				"squadId": "2008-bayern-munich"
			}
		},
		"2010-newcastle-united": { "peter lovenkrands": {
			"name": "Peter Løvenkrands",
			"squadId": "2004-denmark"
		} },
		"2015-bayern-munich": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2015-fc-augsburg": { "halil altintop": {
			"name": "Halil Altıntop",
			"squadId": "2010-schalke-04"
		} },
		"2016-bayern-munich": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2016-spain": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2017-bayern-munich": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2018-bayern-munich": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2019-bayern-munich": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2020-spain": { "thiago": {
			"name": "Thiago Alcantara",
			"squadId": "2020-bayern-munich"
		} },
		"2026-germany": { "pascal gross": {
			"name": "Pascal Groß",
			"squadId": "2024-germany"
		} }
	},
	groups: {
		"carlos eduardo": [[
			"2007-gremio-lib-vice",
			"2013-flamengo-cdb",
			"2009-tsg-hoffenheim"
		], ["2026-mirassol", "2009-fluminense-sula"]],
		"emerson": [
			[
				"1995-gremio-lib",
				"1996-gremio",
				"1999-bayer-leverkusen",
				"2000-bayer-leverkusen"
			],
			["2001-athletico-pr"],
			["2010-fluminense", "2011-corinthians"],
			["1996-portuguesa-vice"],
			["2011-lille"],
			[
				"2017-roma",
				"2019-chelsea",
				"2021-chelsea"
			]
		],
		"fabricio": [
			["1996-portuguesa-vice"],
			[
				"2002-corinthians-vice",
				"2009-cruzeiro-lib-vice",
				"2010-cruzeiro-vice"
			],
			["2004-athletico-pr-vice", "2005-athletico-pr-lib-vice"],
			["2009-flamengo", "2009-tsg-hoffenheim"],
			["clubworldcup-2016-kashima-antlers"],
			["2026-red-bull-bragantino"]
		],
		"frank hartmann": [["1982-1-fc-koln"], ["1986-bayern-munich"]],
		"fritz walter": [["1954-west-germany"], ["1992-vfb-stuttgart"]],
		"heinz muller": [["1968-1-fc-nurnberg"], ["2011-mainz-05"]],
		"jorginho": [[
			"2000-vasco",
			"1993-bayern-munich",
			"1994-bayern-munich",
			"1994-brazil"
		], [
			"2025-flamengo",
			"2025-arsenal",
			"2019-chelsea",
			"2021-chelsea",
			"2023-arsenal",
			"2024-arsenal",
			"2020-italy",
			"2024-italy",
			"2026-flamengo",
			"2016-napoli",
			"2018-napoli"
		]],
		"julio cesar": [
			["1980-flamengo"],
			["1992-flamengo"],
			["2010-fluminense"],
			[
				"2011-corinthians",
				"2012-corinthians-lib",
				"2021-red-bull-bragantino-sula",
				"2008-corinthians-b",
				"2009-corinthians-cdb"
			],
			[
				"2008-inter-milan",
				"2009-inter-milan",
				"2011-inter-milan",
				"2010-inter-milan",
				"copaamerica-2004-brazil"
			],
			["2004-bolivar-sula"],
			[
				"1993-juventus",
				"1995-borussia-dortmund",
				"1996-borussia-dortmund"
			]
		],
		"lajos szucs": [["1972-hungary"], ["1998-1-fc-kaiserslautern"]],
		"lucio": [[
			"2002-brazil",
			"2002-bayer-leverkusen",
			"2010-inter-milan",
			"2008-bayern-munich",
			"2009-bayern-munich",
			"2011-inter-milan",
			"2005-bayern-munich",
			"2006-bayern-munich"
		], ["2007-gremio-lib-vice"]],
		"matthias zimmermann": [["2000-spvgg-unterhaching"], ["2012-borussia-monchengladbach"]],
		"rafinha": [
			["2012-fluminense"],
			[
				"2019-flamengo",
				"2010-schalke-04",
				"2015-bayern-munich",
				"2016-bayern-munich",
				"2017-bayern-munich",
				"2018-bayern-munich",
				"2019-bayern-munich",
				"2022-sao-paulo-sula",
				"2012-bayern-munich",
				"2013-bayern-munich",
				"2023-sao-paulo-cdb",
				"2007-schalke-04",
				"2014-bayern-munich"
			],
			["2021-paris-saint-germain", "2015-barcelona"]
		],
		"ratinho": [["1973-sao-paulo-vice"], ["1998-1-fc-kaiserslautern"]],
		"ze roberto": [["2009-flamengo"], [
			"1996-portuguesa-vice",
			"2007-santos-vice",
			"2013-gremio-vice",
			"2016-palmeiras",
			"2008-bayern-munich",
			"2009-bayern-munich",
			"2002-bayer-leverkusen",
			"1998-brazil",
			"copaamerica-1997-brazil",
			"copaamerica-1999-brazil",
			"2015-palmeiras-cdb",
			"1999-bayer-leverkusen",
			"2000-bayer-leverkusen",
			"2003-bayern-munich",
			"2004-bayern-munich",
			"2005-bayern-munich",
			"2006-bayern-munich"
		]]
	}
};
var identity_default = {
	aliases: {
		"1999-talleres-de-cordoba-conmebol": {
			"astudillo": {
				"name": "Rodrigo Astudillo",
				"squadId": "2002-san-lorenzo-de-almagro-lib"
			},
			"sebastian flores": {
				"name": "Sebastián Flores Coronel",
				"squadId": "1998-rosario-central-conmebol"
			}
		},
		"2005-universidad-catolica-sula": { "dario conca": {
			"name": "Conca",
			"squadId": "2008-fluminense-lib-vice"
		} },
		"2010-ldu-quito-sula": {
			"juan salgueiro": {
				"name": "Juan Manuel Salgueiro",
				"squadId": "2008-estudiantes-de-la-plata-sula"
			},
			"miler bolanos": {
				"name": "Miller Bolaños",
				"squadId": "2009-ldu-quito-lib"
			}
		},
		"2015-river-plate-sula": { "eder balanta": {
			"name": "Eder Alvarez Balanta",
			"squadId": "2013-river-plate"
		} },
		"2017-junior-sula": { "rafael perez": {
			"name": "Rafa Pérez",
			"squadId": "2018-junior-sula"
		} }
	},
	groups: /* @__PURE__ */ JSON.parse("{\"adilson\":[[\"1986-sao-paulo\",\"1989-sao-paulo-vice\",\"1991-sao-paulo\",\"1992-sao-paulo-lib\"],[\"1995-gremio-lib\",\"1996-gremio\"],[\"1980-internacional-lib-vice\"],[\"2019-atletico-mg-sula\"]],\"adriano\":[[\"1978-guarani\"],[\"1992-flamengo\"],[\"2001-athletico-pr\"],[\"2009-flamengo\",\"2011-corinthians\",\"2008-inter-milan\"],[\"2011-santos-lib\",\"2013-gremio-vice\"],[\"2003-sao-paulo-sula\"]],\"ailton\":[[\"1990-flamengo-cdb\",\"1996-gremio\"],[\"1997-cruzeiro-lib\",\"2000-sao-caetano-vice\",\"2001-sao-caetano-vice\",\"2002-sao-caetano-lib-vice\"],[\"2005-pumas-unam-sula\"],[\"2003-sao-paulo-sula\"]],\"alan franco\":[[\"2019-independiente-del-valle-lib\",\"2024-atletico-mg-lib-vice\",\"2026-atletico-mg\",\"2026-ecuador\",\"2025-atletico-mg-sula\",\"2026-atletico-mg-sula\"],[\"2023-sao-paulo-cdb\",\"2017-independiente-sula\"]],\"ale\":[[\"2003-sao-paulo-sula\"],[\"2023-america-mg-sula\"]],\"allan\":[[\"2021-atletico-mg\",\"2025-flamengo\"],[\"2011-vasco-vice\",\"2024-botafogo\",\"2016-napoli\",\"2018-napoli\",\"2019-napoli\",\"2026-botafogo\",\"2011-vasco-da-gama-sula\"],[\"2025-palmeiras-vice\",\"2026-palmeiras-lib\"]],\"anderson\":[[\"2002-corinthians-vice\",\"2009-cruzeiro-lib-vice\"],[\"2005-gremio-b\",\"copaamerica-2007-brazil\",\"2008-man-united\",\"2009-man-united\",\"2010-man-united\",\"2011-man-united\",\"2012-man-united\",\"2013-man-united\",\"2008-manchester-united\",\"2009-manchester-united\",\"2011-manchester-united\"],[\"2012-fluminense\"],[\"2022-athletico-pr-lib-vice\",\"2024-cruzeiro-sula\"],[\"2020-bahia-sula\"]],\"andre\":[[\"1985-coritiba\"],[\"2023-fluminense-lib\"],[\"2012-atletico-mg-vice\"],[\"2004-internacional-sula\"]],\"antonio carlos\":[[\"1990-sao-paulo-vice\",\"1991-sao-paulo\",\"1992-sao-paulo-lib\",\"1993-palmeiras\",\"1994-palmeiras\",\"2007-santos-vice\"],[\"2018-palmeiras\"],[\"2013-sao-paulo-sula\",\"2014-sao-paulo-sula\"]],\"bernardo\":[[\"1986-sao-paulo\",\"1989-sao-paulo-vice\",\"1990-sao-paulo-vice\",\"1991-sao-paulo\",\"1995-corinthians-cdb\"],[\"2009-cruzeiro-lib-vice\",\"2011-vasco-vice\",\"2011-vasco-da-gama-sula\"],[\"2017-rb-leipzig\"]],\"carlos alberto\":[[\"1980-flamengo\",\"1981-flamengo-lib\",\"1983-flamengo\"],[\"2005-corinthians\",\"2008-sao-paulo\",\"2008-werder-bremen\",\"2004-porto\",\"2007-fluminense-cdb\",\"2009-vasco-b\"],[\"2010-goias-sula\"],[\"2003-sao-paulo-sula\"],[\"2023-botafogo-sula\"]],\"carlos miguel\":[[\"1994-gremio-cdb\",\"1995-gremio-lib\",\"1996-gremio\",\"1997-gremio-cdb\"],[\"2025-palmeiras-vice\",\"2026-palmeiras\",\"2026-palmeiras-lib\",\"2023-corinthians-sula\",\"2024-corinthians-sula\"]],\"carlos palacios\":[[\"2007-millonarios-sula\"],[\"2026-boca-juniors-sula\"]],\"cassio\":[[\"1989-vasco\"],[\"2012-corinthians-lib\",\"2015-corinthians\",\"2017-corinthians\",\"2024-cruzeiro-sula\",\"2026-cruzeiro\",\"copaamerica-2019-brazil\",\"2019-corinthians-sula\",\"2023-corinthians-sula\",\"2024-corinthians-sula\"],[\"2009-fluminense-sula\"]],\"charles\":[[\"1988-bahia\"],[\"2011-santos-lib\"],[\"2025-corinthians-cdb\",\"2019-sport-b\",\"2026-corinthians\",\"2024-corinthians-sula\"]],\"cleber\":[[\"1987-sport\"],[\"1993-palmeiras\",\"1994-palmeiras\",\"1997-palmeiras-vice\",\"1999-palmeiras-lib\"],[\"2006-athletico-pr-sula\"],[\"2022-ceara-sula\"]],\"dagoberto\":[[\"1990-corinthians\"],[\"2004-athletico-pr-vice\",\"2007-sao-paulo\",\"2008-sao-paulo\",\"2013-cruzeiro\",\"2014-cruzeiro\",\"2006-athletico-pr-sula\"]],\"danilo\":[[\"2005-sao-paulo-lib\",\"2006-sao-paulo\",\"2011-corinthians\",\"2012-corinthians-lib\",\"2015-corinthians\"],[\"2011-santos-lib\",\"2025-flamengo\",\"2026-flamengo\",\"2026-brazil\",\"2020-juventus\",\"2016-real-madrid\",\"2017-real-madrid\",\"2018-man-city\",\"2019-man-city\",\"copaamerica-2021-brazil\"],[\"2020-palmeiras-lib\",\"2021-palmeiras-lib\",\"2022-palmeiras\",\"2026-botafogo\"],[\"2016-chapecoense-sula\"],[\"2006-athletico-pr-sula\",\"2010-palmeiras-sula\"]],\"diego souza\":[[\"2006-flamengo-cdb\",\"2007-gremio-lib-vice\",\"2011-vasco-vice\",\"2022-gremio-b\",\"2011-vasco-da-gama-sula\"],[\"2011-portuguesa-b\"]],\"douglas\":[[\"2002-santos\"],[\"2012-corinthians-lib\",\"2008-corinthians-b\",\"2009-corinthians-cdb\",\"2016-gremio-cdb\"],[\"2014-sao-paulo-vice\",\"2010-goias-sula\",\"2012-sao-paulo-sula\",\"2013-sao-paulo-sula\"],[\"2007-gremio-lib-vice\"],[\"2011-vasco-da-gama-sula\"]],\"dudu\":[[\"1972-palmeiras\",\"1973-palmeiras\",\"1968-palmeiras-lib-vice\"],[\"2013-gremio-vice\",\"2016-palmeiras\",\"2017-palmeiras-vice\",\"2018-palmeiras\",\"2021-palmeiras-lib\",\"2022-palmeiras\",\"2023-palmeiras\",\"2024-palmeiras-vice\",\"2015-palmeiras-cdb\",\"2025-atletico-mg-sula\",\"2026-atletico-mg\",\"2026-atletico-mg-sula\"],[\"1979-vasco-vice\"],[\"2022-atletico-goianiense-sula\"]],\"edinho\":[[\"1988-bahia\"],[\"2005-internacional-vice\",\"2006-internacional-lib\",\"2012-fluminense\",\"2008-internacional-sula\",\"2004-internacional-sula\",\"2010-palmeiras-sula\"],[\"1995-santos-vice\"]],\"edson\":[[\"1978-guarani\"],[\"1980-flamengo\",\"1981-flamengo-lib\",\"1982-flamengo\",\"1985-coritiba\"],[\"1971-sao-paulo-vice\"],[\"2022-atletico-goianiense-sula\"]],\"eduardo\":[[\"1974-cruzeiro-vice\",\"1975-cruzeiro-vice\",\"1976-cruzeiro-lib\",\"1977-cruzeiro-lib-vice\"],[\"2024-botafogo\",\"2023-botafogo-sula\"]],\"emmanuel martinez\":[[\"2007-river-plate-sula\"],[\"2023-america-mg-sula\"]],\"erick\":[[\"2019-athletico-pr-cdb\",\"2022-athletico-pr-lib-vice\",\"2026-bahia\",\"2021-athletico-pr-sula\"],[\"2026-vitoria\",\"2022-ceara-sula\"]],\"fabiano\":[[\"2001-athletico-pr\",\"2004-athletico-pr-vice\",\"2003-sao-paulo-sula\"],[\"2016-palmeiras\"]],\"fabricio\":[[\"1996-portuguesa-vice\"],[\"2002-corinthians-vice\",\"2009-cruzeiro-lib-vice\",\"2010-cruzeiro-vice\",\"2013-sao-paulo-sula\"],[\"2004-athletico-pr-vice\",\"2005-athletico-pr-lib-vice\",\"2006-athletico-pr-sula\"],[\"2009-flamengo\",\"2010-palmeiras-sula\"],[\"clubworldcup-2016-kashima-antlers\"],[\"2026-red-bull-bragantino\"]],\"felix torres\":[[\"1991-olimpia-lib\"],[\"2025-corinthians-cdb\",\"2026-ecuador\",\"2026-internacional\",\"2024-corinthians-sula\"]],\"fernandao\":[[\"2004-internacional-sula\"],[\"2020-bahia-sula\"]],\"flavio\":[[\"1987-sport\"],[\"1991-sao-paulo\"],[\"2001-athletico-pr\"],[\"2004-santos\"],[\"1989-sao-paulo-vice\",\"1990-sao-paulo-vice\"],[\"2020-bahia-sula\"]],\"gabriel\":[[\"1991-bragantino-vice\"],[\"2004-santo-andre\"],[\"2007-fluminense-cdb\",\"2008-fluminense-lib-vice\",\"2003-sao-paulo-sula\"],[\"2013-flamengo-cdb\"],[\"2015-palmeiras-cdb\",\"2017-corinthians\",\"2022-internacional-vice\",\"2019-corinthians-sula\"],[\"2026-vitoria\",\"2016-napoli\"]],\"gil\":[[\"1985-coritiba\"],[\"1988-bahia\"],[\"2010-cruzeiro-vice\",\"2015-corinthians\",\"2019-corinthians-sula\",\"2023-corinthians-sula\"],[\"2002-corinthians-vice\"],[\"2016-chapecoense-sula\"]],\"gilberto\":[[\"1993-sao-paulo-lib\",\"1995-santos-vice\"],[\"1998-cruzeiro-vice\",\"2000-vasco\",\"2010-cruzeiro-vice\"],[\"2018-fluminense-sula\"],[\"2020-bahia-sula\"]],\"gonzalo martinez\":[[\"2007-millonarios-sula\"],[\"2015-river-plate-sula\"]],\"henrique\":[[\"2000-vasco\"],[\"2010-cruzeiro-vice\",\"2011-santos-lib\",\"2013-cruzeiro\",\"2014-cruzeiro\",\"2009-cruzeiro-lib-vice\",\"2017-cruzeiro-cdb\",\"2018-cruzeiro-cdb\"],[\"1994-corinthians-vice\"],[\"2019-corinthians-sula\"]],\"hugo\":[[\"2005-corinthians\",\"2007-sao-paulo\",\"2008-sao-paulo\"],[\"2021-goias-b\",\"2025-corinthians-cdb\",\"2026-corinthians\",\"2024-corinthians-sula\"],[\"2021-botafogo-b\",\"2023-botafogo-sula\"]],\"jadson\":[[\"2013-sao-paulo-sula\",\"2019-corinthians-sula\",\"2004-athletico-pr-vice\",\"2012-sao-paulo-sula\",\"2015-corinthians\",\"2017-corinthians\"],[\"2018-fluminense-sula\",\"2020-bahia-sula\"]],\"jair\":[[\"1975-internacional\",\"1976-internacional\",\"1979-internacional\",\"1980-internacional-lib-vice\"],[\"2021-atletico-mg\",\"2019-atletico-mg-sula\"],[\"1979-vasco-vice\"],[\"1985-bangu-vice\"]],\"janderson\":[[\"2019-corinthians-sula\"],[\"2023-botafogo-sula\"]],\"jean carlos\":[[\"2002-sao-caetano-lib-vice\",\"2004-santo-andre\"],[\"2019-nautico-c\"],[\"2022-atletico-goianiense-sula\"]],\"jesus castillo\":[[\"2021-sporting-cristal-sula\"],[\"2025-alianza-lima-sula\"]],\"joao paulo\":[[\"copaamerica-1979-brazil\",\"1983-santos-vice\",\"copaamerica-1983-brazil\"],[\"1986-guarani-vice\",\"1987-guarani-vice\",\"copaamerica-1991-brazil\"],[\"2011-joinville-c\"],[\"2020-santos-lib-vice\",\"2024-santos-b\",\"2026-santos\",\"2021-santos-sula\"],[\"2020-seattle-sounders-fc\"],[\"2009-fluminense-sula\"]],\"joao pedro\":[[\"1987-sport\"],[\"2023-gremio-vice\",\"2020-bahia-sula\"],[\"2025-corinthians-cdb\"],[\"clubworldcup-2025-chelsea\"]],\"jonathan\":[[\"2009-cruzeiro-lib-vice\",\"2010-cruzeiro-vice\",\"2019-athletico-pr-cdb\",\"2018-athletico-pr-sula\"],[\"2017-csa-c\"],[\"2019-manaus-d\"],[\"2021-botafogo-b\"],[\"2023-criciuma-b\"],[\"2011-vasco-da-gama-sula\"]],\"jorge rodriguez\":[[\"2009-river-plate-uru-sula\"],[\"2023-estudiantes-de-la-plata-sula\",\"2025-monterrey\"],[\"2023-toluca\"]],\"jorginho\":[[\"2000-vasco\"],[\"2025-flamengo\",\"2025-arsenal\",\"2019-chelsea\",\"2021-chelsea\",\"2023-arsenal\",\"2024-arsenal\",\"2020-italy\",\"2024-italy\",\"2026-flamengo\",\"2016-napoli\",\"2018-napoli\"],[\"2022-atletico-goianiense-sula\"]],\"julio cesar\":[[\"1980-flamengo\"],[\"1992-flamengo\"],[\"2010-fluminense\"],[\"2011-corinthians\",\"2012-corinthians-lib\",\"2021-red-bull-bragantino-sula\",\"2008-corinthians-b\",\"2009-corinthians-cdb\"],[\"2008-inter-milan\",\"2009-inter-milan\",\"2011-inter-milan\",\"2010-inter-milan\",\"copaamerica-2004-brazil\"],[\"2004-bolivar-sula\"],[\"2018-fluminense-sula\"],[\"2023-america-mg-sula\"]],\"juninho\":[[\"2012-palmeiras-cdb\",\"2013-palmeiras-b\"],[\"2015-tigres-uanl-lib\",\"2012-tigres-uanl\",\"2016-tigres-uanl\",\"2019-tigres-uanl\"],[\"2017-palmeiras-vice\",\"2020-bahia-sula\"],[\"2011-la-galaxy\",\"2014-la-galaxy\"],[\"2023-america-mg-sula\"]],\"kleber\":[[\"1998-corinthians\",\"1999-corinthians\",\"2002-corinthians-vice\",\"2007-santos-vice\",\"2009-internacional-vice\",\"2010-internacional-lib\"],[\"2001-athletico-pr\"],[\"1999-atletico-mg-vice\"],[\"2010-cruzeiro-vice\",\"2013-gremio-vice\",\"2009-cruzeiro-lib-vice\",\"2012-palmeiras-cdb\",\"2003-sao-paulo-sula\",\"2010-palmeiras-sula\"]],\"leandro\":[[\"1980-flamengo\",\"1981-flamengo-lib\",\"1982-flamengo\",\"1983-flamengo\"],[\"2002-santos\",\"2003-santos-vice\"],[\"2003-cruzeiro\"],[\"2006-sao-paulo\",\"2007-sao-paulo\"],[\"2002-corinthians-vice\"]],\"lima\":[[\"1962-santos-lib\",\"1963-santos-lib\"],[\"2023-fluminense-lib\",\"2022-ceara-sula\"],[\"1974-cruzeiro-vice\"]],\"luan\":[[\"2013-atletico-mg-lib\",\"2015-atletico-mg-vice\",\"2019-atletico-mg-sula\"],[\"2013-cruzeiro\",\"2010-palmeiras-sula\"],[\"2017-gremio-lib\",\"2023-gremio-vice\"],[\"2017-palmeiras-vice\",\"2018-palmeiras\",\"2020-palmeiras-lib\",\"2021-palmeiras-lib\",\"2022-palmeiras\",\"2023-palmeiras\"]],\"luciano\":[[\"1995-gremio-lib\",\"1996-gremio\"],[\"2015-corinthians\",\"2022-sao-paulo-sula\",\"2023-sao-paulo-cdb\",\"2018-fluminense-sula\"],[\"1986-guarani-vice\",\"1987-guarani-vice\"],[\"2000-sao-caetano-vice\",\"2001-sao-caetano-vice\",\"2002-sao-caetano-lib-vice\"]],\"luis paz\":[[\"2019-zulia-sula\"],[\"2025-bolivar-sula\"]],\"luis suarez\":[[\"1961-barcelona\",\"1964-inter-milan\",\"1965-inter-milan\",\"1967-inter-milan\"],[\"uruguay-2010\",\"2014-liverpool\",\"2015-barcelona\",\"2023-gremio-vice\",\"2025-inter-miami-cf\",\"copaamerica-2011-uruguay\",\"2022-nacional-sula\"],[\"1964-independiente-lib\",\"1965-independiente-lib\"],[\"2026-colombia\"]],\"luiz felipe\":[[\"2020-santos-lib-vice\",\"2021-santos-sula\"],[\"2025-ponte-preta-c\"],[\"2025-marseille\"]],\"madson\":[[\"2010-santos-cdb\"],[\"2020-santos-lib-vice\",\"2021-santos-sula\"]],\"maicon\":[[\"2003-cruzeiro\",\"2008-inter-milan\",\"2009-inter-milan\",\"2011-inter-milan\",\"2014-roma\",\"2015-roma\",\"2010-inter-milan\",\"copaamerica-2004-brazil\",\"copaamerica-2007-brazil\"],[\"2017-gremio-lib\",\"2012-sao-paulo-sula\",\"2016-gremio-cdb\",\"2013-sao-paulo-sula\",\"2014-sao-paulo-sula\"]],\"marco antonio\":[[\"1987-sport\"],[\"1995-gremio-lib\",\"1996-gremio\"],[\"2005-sao-paulo-lib\",\"2003-sao-paulo-sula\"],[\"1979-vasco-vice\"],[\"1986-guarani-vice\"]],\"marcos\":[[\"1991-sao-paulo\",\"1992-sao-paulo-lib\"],[\"1993-palmeiras\",\"1997-palmeiras-vice\",\"1999-palmeiras-lib\",\"2000-palmeiras-lib-vice\",\"1998-palmeiras-cdb\",\"copaamerica-1999-brazil\",\"2002-brazil\",\"2010-palmeiras-sula\"]],\"marinho\":[[\"1980-flamengo\",\"1981-flamengo-lib\",\"1982-flamengo\",\"1983-flamengo\"],[\"2005-corinthians\"],[\"2019-santos-vice\",\"2022-flamengo-lib\",\"2020-santos-lib-vice\",\"2023-fortaleza-sula\",\"2021-santos-sula\"],[\"1977-atletico-mg-vice\",\"1985-bangu-vice\"],[\"2004-athletico-pr-vice\"]],\"marlon\":[[\"2001-sao-caetano-vice\",\"2002-sao-caetano-lib-vice\"],[\"2023-fluminense-lib\"],[\"2026-gremio\",\"2024-cruzeiro-sula\",\"2018-fluminense-sula\"],[\"2023-america-mg-sula\"]],\"matheuzinho\":[[\"2020-flamengo\",\"2021-flamengo-vice\",\"2022-flamengo-lib\",\"2025-corinthians-cdb\",\"2026-corinthians\",\"2024-corinthians-sula\"],[\"2026-vitoria\"]],\"maycon\":[[\"2017-corinthians\",\"2025-corinthians-cdb\",\"2026-atletico-mg\",\"2023-corinthians-sula\",\"2026-atletico-mg-sula\"],[\"2023-amazonas-c\"]],\"michel\":[[\"2002-santos\",\"2003-santos-vice\"],[\"2006-internacional-lib\"],[\"2017-gremio-lib\"],[\"2006-athletico-pr-sula\"]],\"nicolas fernandez\":[[\"2023-defensa-y-justicia-sula\"],[\"2023-estudiantes-de-la-plata-sula\"],[\"2025-universidad-de-chile-sula\"]],\"osvaldo\":[[\"1982-gremio-vice\",\"1983-gremio-lib\",\"1984-gremio-lib-vice\"],[\"2014-sao-paulo-vice\",\"2018-fortaleza-b\",\"2023-vitoria-b\",\"2026-vitoria\",\"2012-sao-paulo-sula\",\"2013-sao-paulo-sula\",\"2014-sao-paulo-sula\"]],\"para\":[[\"2004-santo-andre\",\"2010-santos-cdb\",\"2011-santos-lib\",\"2013-gremio-vice\",\"2018-flamengo-vice\",\"2019-flamengo\",\"2019-santos-vice\",\"2020-santos-lib-vice\",\"2017-flamengo-sula\",\"2021-santos-sula\"],[\"2022-mirassol-c\"]],\"patric\":[[\"2011-vasco-da-gama-sula\"],[\"2019-atletico-mg-sula\"]],\"paulinho\":[[\"1985-coritiba\"],[\"2011-corinthians\",\"2012-corinthians-lib\",\"2024-corinthians-sula\"],[\"1979-vasco-vice\"],[\"1982-gremio-vice\"],[\"2016-santos-vice\"],[\"2025-palmeiras-vice\",\"2024-atletico-mg-lib-vice\",\"2026-palmeiras\",\"2026-palmeiras-lib\"]],\"pedrinho\":[[\"1997-vasco\",\"1998-vasco-lib\",\"2000-vasco\",\"2007-santos-vice\"],[\"1999-palmeiras-lib\"],[\"2017-corinthians\",\"2019-corinthians-sula\"],[\"1980-atletico-mg-vice\"],[\"2022-athletico-pr-lib-vice\",\"2021-athletico-pr-sula\"],[\"2021-red-bull-bragantino-sula\",\"2023-america-mg-sula\"]],\"pedro\":[[\"2018-fluminense-sula\"],[\"2023-corinthians-sula\"]],\"pedro henrique\":[[\"2017-corinthians\",\"2022-athletico-pr-lib-vice\",\"2026-red-bull-bragantino\",\"2021-athletico-pr-sula\"],[\"2022-internacional-vice\",\"2024-corinthians-sula\"]],\"rafael\":[[\"1985-coritiba\"],[\"2011-santos-lib\",\"2016-napoli\",\"2018-napoli\"],[\"2010-cruzeiro-vice\",\"2013-cruzeiro\",\"2014-cruzeiro\",\"2021-atletico-mg\"],[\"2016-lyon\",\"2009-man-united\",\"2010-man-united\",\"2011-man-united\",\"2012-man-united\",\"2013-man-united\",\"2009-manchester-united\",\"2011-manchester-united\",\"2023-botafogo-sula\"],[\"2009-fluminense-sula\"]],\"ramon\":[[\"1997-vasco\",\"1998-vasco-lib\",\"2000-vasco\"],[\"2011-corinthians\",\"2012-corinthians-lib\"],[\"1979-vasco-vice\"],[\"2007-gremio-lib-vice\"],[\"2020-bahia-sula\"]],\"renan\":[[\"2005-sao-paulo-lib\"],[\"2005-internacional-vice\",\"2006-internacional-lib\",\"2010-internacional-lib\"],[\"2021-palmeiras-lib\"],[\"2022-atletico-goianiense-sula\"]],\"ricardinho\":[[\"2003-sao-paulo-sula\"],[\"2022-atletico-goianiense-sula\"]],\"rodriguinho\":[[\"2001-athletico-pr\"],[\"2010-fluminense\"],[\"2015-corinthians\",\"2017-corinthians\",\"2020-bahia-sula\"],[\"2023-america-mg-sula\"]],\"romulo\":[[\"1984-vasco-vice\"],[\"1986-sao-paulo\"],[\"2008-santo-andre-b\"],[\"2011-vasco-vice\",\"2018-flamengo-vice\",\"2017-flamengo-sula\",\"2011-vasco-da-gama-sula\"],[\"2022-athletico-pr-lib-vice\"],[\"2026-tigres-uanl\"]],\"ronaldo\":[[\"1971-atletico-mg\"],[\"1972-palmeiras\",\"1973-palmeiras\"],[\"1988-bahia\"],[\"1995-santos-vice\"],[\"1998-cruzeiro-vice\"],[\"2020-bahia-sula\"],[\"2022-atletico-goianiense-sula\"]],\"ryan\":[[\"2024-athletic-c\"],[\"2025-corinthians-cdb\",\"2024-corinthians-sula\"]],\"souza\":[[\"2001-athletico-pr\"],[\"2005-sao-paulo-lib\",\"2006-sao-paulo\",\"2007-sao-paulo\",\"2008-sao-paulo\"],[\"2013-cruzeiro\"],[\"1994-corinthians-vice\"],[\"2008-gremio-vice\"],[\"2013-gremio-vice\",\"2014-sao-paulo-vice\",\"2014-sao-paulo-sula\"]],\"valber\":[[\"1992-botafogo-vice\",\"1992-sao-paulo-lib\",\"1993-sao-paulo-lib\",\"1994-sao-paulo-lib-vice\",\"1997-vasco\",\"1998-vasco-lib\"],[\"2013-sampaio-correa-c\",\"2006-athletico-pr-sula\"]],\"vitor\":[[\"1974-cruzeiro-vice\",\"1975-cruzeiro-vice\",\"1976-cruzeiro-lib\"],[\"1980-flamengo\",\"1981-flamengo-lib\",\"1982-flamengo\",\"1983-flamengo\"],[\"1991-sao-paulo\",\"1992-sao-paulo-lib\",\"1993-sao-paulo-lib\",\"1998-vasco-lib\",\"1994-sao-paulo-lib-vice\",\"1995-corinthians-cdb\",\"1996-cruzeiro-cdb\",\"1997-cruzeiro-lib\",\"1998-cruzeiro-vice\"],[\"2010-palmeiras-sula\"]],\"wellington\":[[\"2002-santos\",\"2004-internacional-sula\"],[\"2008-sao-paulo\",\"2014-sao-paulo-vice\",\"2012-sao-paulo-sula\",\"2018-athletico-pr-sula\",\"2019-athletico-pr-cdb\",\"2013-sao-paulo-sula\"]],\"wesley\":[[\"2020-palmeiras-lib\",\"2021-palmeiras-lib\",\"2022-palmeiras\"],[\"2025-flamengo\"],[\"2007-santos-vice\"],[\"2024-cruzeiro-sula\"],[\"2023-corinthians-sula\",\"2024-corinthians-sula\"]],\"william\":[[\"1989-vasco\"],[\"2002-santos\",\"2003-santos-vice\",\"2004-santos\",\"2013-ponte-preta-sula\",\"2009-avai-guest\"],[\"1992-botafogo-vice\"],[\"2007-gremio-lib-vice\",\"2008-corinthians-b\",\"2009-corinthians-cdb\"],[\"2024-cruzeiro-sula\",\"2026-cruzeiro\"]],\"wilson\":[[\"1990-corinthians\",\"1994-corinthians-vice\"],[\"2005-internacional-vice\",\"2006-internacional-lib\",\"2004-internacional-sula\"]],\"ze roberto\":[[\"2009-flamengo\",\"2010-schalke-04\"],[\"1996-portuguesa-vice\",\"2007-santos-vice\",\"2013-gremio-vice\",\"2016-palmeiras\",\"2008-bayern-munich\",\"2009-bayern-munich\",\"2002-bayer-leverkusen\",\"1998-brazil\",\"copaamerica-1997-brazil\",\"copaamerica-1999-brazil\",\"2015-palmeiras-cdb\"],[\"2022-ceara-sula\"]]}")
};
var homonyms_default = {
	ademir: [["1974-vasco"], ["1983-gremio-lib"]],
	adilson: [[
		"1986-sao-paulo",
		"1989-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib"
	], ["1995-gremio-lib", "1996-gremio"]],
	adriano: [
		["1978-guarani"],
		["1992-flamengo"],
		["2001-athletico-pr"],
		["2009-flamengo", "2011-corinthians"],
		["2011-santos-lib", "2013-gremio-vice"]
	],
	alex: [
		["1995-botafogo"],
		["1998-vasco-lib"],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2003-cruzeiro"
		],
		["2002-santos", "2003-santos-vice"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2011-corinthians",
			"2012-corinthians-lib"
		]
	],
	alexandre: [["1978-guarani"], ["1991-sao-paulo", "1992-sao-paulo-lib"]],
	allan: [
		["2021-atletico-mg", "2025-flamengo"],
		["2011-vasco-vice", "2024-botafogo"],
		["2025-palmeiras-vice"]
	],
	almir: [["1963-santos-lib"], ["1981-sao-paulo-vice", "1985-coritiba"]],
	amaral: [["1978-guarani"], [
		"1993-palmeiras",
		"1994-palmeiras",
		"1997-palmeiras-vice",
		"1998-corinthians",
		"1999-corinthians"
	]],
	andre: [
		["1985-coritiba"],
		["2023-fluminense-lib"],
		["2012-atletico-mg-vice"]
	],
	"antonio carlos": [[
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-palmeiras",
		"1994-palmeiras",
		"2007-santos-vice"
	], ["2018-palmeiras"]],
	artur: [["2003-cruzeiro"], ["2023-palmeiras"]],
	batista: [["1963-santos-lib"], [
		"1975-internacional",
		"1976-internacional",
		"1979-internacional",
		"1982-gremio-vice"
	]],
	betao: [
		["1987-sport"],
		["2005-corinthians"],
		["1983-santos-vice"]
	],
	beto: [
		["1971-atletico-mg"],
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib"
		],
		["1995-botafogo"]
	],
	bobo: [["1988-bahia", "1989-sao-paulo-vice"], ["2005-corinthians"]],
	bruno: [["2009-flamengo"], ["2012-fluminense"]],
	"bruno henrique": [[
		"2015-corinthians",
		"2017-palmeiras-vice",
		"2018-palmeiras"
	], [
		"2019-flamengo",
		"2020-flamengo",
		"2021-flamengo-vice",
		"2022-flamengo-lib",
		"2025-flamengo"
	]],
	capitao: [
		["1978-guarani"],
		["1986-sao-paulo"],
		["1996-portuguesa-vice"]
	],
	careca: [["1971-atletico-mg"], ["1978-guarani", "1986-sao-paulo"]],
	"carlos alberto": [[
		"1980-flamengo",
		"1981-flamengo-lib",
		"1983-flamengo"
	], ["2005-corinthians", "2008-sao-paulo"]],
	cassio: [["1989-vasco"], [
		"2012-corinthians-lib",
		"2015-corinthians",
		"2017-corinthians"
	]],
	cesar: [
		["1983-gremio-lib"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo"
		],
		["2000-sao-caetano-vice"]
	],
	charles: [["1988-bahia"], ["2011-santos-lib"]],
	chicao: [
		[
			"1973-sao-paulo-vice",
			"1977-sao-paulo",
			"1980-atletico-mg-vice"
		],
		["2011-corinthians", "2012-corinthians-lib"],
		["1992-botafogo-vice"]
	],
	claudinho: [
		["1978-guarani"],
		["1983-gremio-lib"],
		["1993-vitoria-vice"]
	],
	claudio: [
		["1974-vasco"],
		["1987-sport"],
		[
			"1992-flamengo",
			"1993-palmeiras",
			"1994-palmeiras"
		],
		["1995-botafogo"]
	],
	cleber: [["1987-sport"], [
		"1993-palmeiras",
		"1994-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib"
	]],
	dagoberto: [["1990-corinthians"], [
		"2004-athletico-pr-vice",
		"2007-sao-paulo",
		"2008-sao-paulo",
		"2013-cruzeiro",
		"2014-cruzeiro"
	]],
	danilo: [
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2011-corinthians",
			"2012-corinthians-lib",
			"2015-corinthians"
		],
		["2011-santos-lib", "2025-flamengo"],
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras"
		]
	],
	dida: [["1985-coritiba"], [
		"1993-vitoria-vice",
		"1998-cruzeiro-vice",
		"1999-corinthians",
		"2013-gremio-vice"
	]],
	douglas: [
		["2002-santos"],
		["2012-corinthians-lib"],
		["2014-sao-paulo-vice"]
	],
	dudu: [
		["1972-palmeiras", "1973-palmeiras"],
		[
			"2013-gremio-vice",
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras",
			"2024-palmeiras-vice"
		],
		["1979-vasco-vice"]
	],
	edilson: [[
		"1993-palmeiras",
		"1994-palmeiras",
		"1998-corinthians",
		"1999-corinthians"
	], ["2015-corinthians", "2017-gremio-lib"]],
	edinho: [
		["1988-bahia"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2012-fluminense"
		],
		["1995-santos-vice"]
	],
	edson: [
		["1978-guarani"],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1985-coritiba"
		],
		["1971-sao-paulo-vice"]
	],
	eduardo: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib"
	], ["2024-botafogo"]],
	emerson: [
		["1995-gremio-lib", "1996-gremio"],
		["2001-athletico-pr"],
		["2010-fluminense", "2011-corinthians"],
		["1996-portuguesa-vice"]
	],
	fabiano: [["2001-athletico-pr", "2004-athletico-pr-vice"], ["2016-palmeiras"]],
	fabinho: [
		["1990-corinthians"],
		["1992-flamengo"],
		["2004-santos", "2006-internacional-lib"],
		["2023-palmeiras"],
		["1998-cruzeiro-vice"],
		["2002-corinthians-vice"]
	],
	felipe: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2011-vasco-vice"
		],
		["2015-corinthians"],
		["2007-santos-vice"]
	],
	flavio: [
		["1987-sport"],
		["1991-sao-paulo"],
		["2001-athletico-pr"],
		["2004-santos"],
		["1989-sao-paulo-vice", "1990-sao-paulo-vice"]
	],
	gaucho: [["1974-vasco", "1979-vasco-vice"], ["1992-flamengo"]],
	gerson: [
		["1985-coritiba"],
		["1990-corinthians"],
		[
			"2019-flamengo",
			"2020-flamengo",
			"2025-flamengo"
		],
		["1971-sao-paulo-vice"]
	],
	getulio: [["1962-santos-lib"], [
		"1977-sao-paulo",
		"1981-sao-paulo-vice",
		"1984-fluminense"
	]],
	giba: [["1983-gremio-lib"], ["1987-guarani-vice", "1990-corinthians"]],
	gil: [
		["1985-coritiba"],
		["1988-bahia"],
		["2010-cruzeiro-vice", "2015-corinthians"],
		["2002-corinthians-vice"]
	],
	gilberto: [["1993-sao-paulo-lib", "1995-santos-vice"], [
		"1998-cruzeiro-vice",
		"2000-vasco",
		"2010-cruzeiro-vice"
	]],
	gilmar: [
		["1962-santos-lib", "1963-santos-lib"],
		[
			"1979-internacional",
			"1986-sao-paulo",
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1992-flamengo"
		],
		["1992-sao-paulo-lib", "1993-sao-paulo-lib"],
		["1978-palmeiras-vice"],
		["1985-bangu-vice"],
		["1986-guarani-vice", "1987-guarani-vice"]
	],
	gomes: [["1978-guarani", "1985-coritiba"], ["2003-cruzeiro"]],
	guilherme: [
		["1993-sao-paulo-lib"],
		["2012-atletico-mg-vice", "2013-atletico-mg-lib"],
		["1999-atletico-mg-vice", "2002-corinthians-vice"]
	],
	henrique: [
		["2000-vasco"],
		[
			"2010-cruzeiro-vice",
			"2011-santos-lib",
			"2013-cruzeiro",
			"2014-cruzeiro"
		],
		["1994-corinthians-vice"]
	],
	indio: [
		["1985-coritiba"],
		["1998-corinthians", "1999-corinthians"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2009-internacional-vice",
			"2010-internacional-lib"
		]
	],
	ivan: [
		[
			"1989-sao-paulo-vice",
			"1990-sao-paulo-vice",
			"1991-sao-paulo",
			"1992-sao-paulo-lib"
		],
		["2001-athletico-pr", "2004-athletico-pr-vice"],
		["1979-vasco-vice", "1984-vasco-vice"]
	],
	jailson: [
		["1974-vasco"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib"
		],
		["2017-gremio-lib"]
	],
	jair: [
		[
			"1975-internacional",
			"1976-internacional",
			"1979-internacional"
		],
		["2021-atletico-mg"],
		["1979-vasco-vice"],
		["1985-bangu-vice"]
	],
	"joao carlos": [
		["1963-santos-lib"],
		["1972-palmeiras", "1973-palmeiras"],
		["1975-internacional", "1979-internacional"],
		["1978-guarani"],
		["1999-corinthians"],
		["1998-cruzeiro-vice"]
	],
	jorginho: [["2000-vasco"], ["2025-flamengo"]],
	"julio cesar": [
		["1980-flamengo"],
		["1992-flamengo"],
		["2010-fluminense"],
		["2011-corinthians", "2012-corinthians-lib"]
	],
	junior: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo",
			"1992-flamengo"
		],
		[
			"1997-palmeiras-vice",
			"1999-palmeiras-lib",
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		["1991-bragantino-vice"],
		["1993-vitoria-vice"]
	],
	kleber: [
		[
			"1998-corinthians",
			"1999-corinthians",
			"2002-corinthians-vice",
			"2007-santos-vice",
			"2009-internacional-vice",
			"2010-internacional-lib"
		],
		["2001-athletico-pr"],
		["1999-atletico-mg-vice"],
		["2010-cruzeiro-vice", "2013-gremio-vice"]
	],
	leandro: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2002-santos", "2003-santos-vice"],
		["2003-cruzeiro"],
		["2006-sao-paulo", "2007-sao-paulo"],
		["2002-corinthians-vice"]
	],
	leo: [[
		"2002-santos",
		"2003-santos-vice",
		"2004-santos",
		"2011-santos-lib"
	], [
		"2008-gremio-vice",
		"2010-cruzeiro-vice",
		"2013-cruzeiro",
		"2014-cruzeiro"
	]],
	leonardo: [["1990-sao-paulo-vice", "1991-sao-paulo"], ["2004-santos"]],
	lima: [
		["1962-santos-lib", "1963-santos-lib"],
		["2023-fluminense-lib"],
		["1974-cruzeiro-vice"]
	],
	lino: [
		["1975-internacional", "1976-internacional"],
		["1981-flamengo-lib"],
		["1983-santos-vice"]
	],
	luan: [
		["2013-atletico-mg-lib", "2015-atletico-mg-vice"],
		["2013-cruzeiro"],
		["2017-gremio-lib", "2023-gremio-vice"],
		[
			"2017-palmeiras-vice",
			"2018-palmeiras",
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras",
			"2023-palmeiras"
		]
	],
	luciano: [
		["1995-gremio-lib", "1996-gremio"],
		["2015-corinthians"],
		["1986-guarani-vice", "1987-guarani-vice"],
		["2000-sao-caetano-vice", "2001-sao-caetano-vice"]
	],
	"luis suarez": [
		[
			"1961-barcelona",
			"1964-inter-milan",
			"1965-inter-milan",
			"1967-inter-milan"
		],
		[
			"uruguay-2010",
			"2014-liverpool",
			"2015-barcelona",
			"2023-gremio-vice"
		],
		["1964-independiente-lib", "1965-independiente-lib"],
		["2026-colombia"]
	],
	luisinho: [
		["1987-sport"],
		[
			"1994-corinthians-vice",
			"1997-vasco",
			"1998-vasco-lib"
		],
		["1980-atletico-mg-vice"]
	],
	macedo: [["1978-guarani"], [
		"1991-sao-paulo",
		"1992-sao-paulo-lib",
		"1993-sao-paulo-lib",
		"1995-santos-vice"
	]],
	maicon: [["2003-cruzeiro"], ["2017-gremio-lib"]],
	marcelo: [
		["1974-vasco"],
		["2005-corinthians"],
		["2023-fluminense-lib"],
		["1977-atletico-mg-vice"],
		["1991-bragantino-vice"]
	],
	marcio: [
		["1987-sport"],
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["1977-atletico-mg-vice"]
	],
	"marco antonio": [
		["1987-sport"],
		["1995-gremio-lib", "1996-gremio"],
		["2005-sao-paulo-lib"],
		["1979-vasco-vice"],
		["1986-guarani-vice"]
	],
	"marco aurelio": [["1985-coritiba"], ["1989-vasco"]],
	marcos: [["1991-sao-paulo", "1992-sao-paulo-lib"], [
		"1993-palmeiras",
		"1997-palmeiras-vice",
		"1999-palmeiras-lib"
	]],
	mariano: [["1975-cruzeiro-vice", "1976-cruzeiro-lib"], ["2010-fluminense", "2021-atletico-mg"]],
	marinho: [
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		["2005-corinthians"],
		["2019-santos-vice", "2022-flamengo-lib"],
		["1977-atletico-mg-vice", "1985-bangu-vice"],
		["2004-athletico-pr-vice"]
	],
	marquinhos: [
		["1988-bahia"],
		["1992-flamengo"],
		["2012-corinthians-lib"],
		["1997-palmeiras-vice"]
	],
	mauro: [
		["1978-guarani"],
		["1990-corinthians"],
		["1992-flamengo"],
		["2004-santos"]
	],
	michel: [
		["2002-santos", "2003-santos-vice"],
		["2006-internacional-lib"],
		["2017-gremio-lib"]
	],
	miranda: [["1978-guarani"], [
		"2006-sao-paulo",
		"2007-sao-paulo",
		"2008-sao-paulo"
	]],
	mirandinha: [["1973-sao-paulo-vice", "1977-sao-paulo"], ["1998-corinthians", "1999-corinthians"]],
	moises: [
		["1974-vasco"],
		["1995-botafogo"],
		[
			"2016-palmeiras",
			"2017-palmeiras-vice",
			"2018-palmeiras"
		],
		[
			"2017-corinthians",
			"2020-internacional-vice",
			"2022-internacional-vice"
		],
		["1976-corinthians-vice"]
	],
	morais: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib"
	], ["2011-corinthians"]],
	murilo: [["1995-gremio-lib", "1996-gremio"], [
		"2022-palmeiras",
		"2023-palmeiras",
		"2024-palmeiras-vice",
		"2025-palmeiras-vice"
	]],
	nei: [
		[
			"1972-palmeiras",
			"1973-palmeiras",
			"1978-palmeiras-vice"
		],
		["1998-corinthians", "1999-corinthians"],
		["2010-internacional-lib"],
		["1981-sao-paulo-vice"],
		["1984-vasco-vice"],
		["1986-guarani-vice", "1987-guarani-vice"],
		["1991-bragantino-vice"]
	],
	nelsinho: [["1973-sao-paulo-vice", "1977-sao-paulo"], [
		"1986-sao-paulo",
		"1989-sao-paulo-vice",
		"1990-sao-paulo-vice",
		"1991-sao-paulo",
		"1992-sao-paulo-lib"
	]],
	nelson: [["1980-flamengo"], ["1998-vasco-lib"]],
	palhinha: [[
		"1974-cruzeiro-vice",
		"1975-cruzeiro-vice",
		"1976-cruzeiro-lib",
		"1980-atletico-mg-vice"
	], ["1992-sao-paulo-lib", "1993-sao-paulo-lib"]],
	paulinho: [
		["1985-coritiba"],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"],
		["1982-gremio-vice"],
		["2016-santos-vice"],
		["2025-palmeiras-vice"]
	],
	"paulo cesar": [
		["1974-vasco"],
		["2004-santos"],
		["1979-vasco-vice"],
		["1981-sao-paulo-vice"],
		["1982-gremio-vice"],
		["1989-sao-paulo-vice"],
		["1998-cruzeiro-vice"]
	],
	"paulo roberto": [
		[
			"1981-gremio",
			"1982-gremio-vice",
			"1983-gremio-lib",
			"1989-vasco",
			"1994-corinthians-vice"
		],
		["2017-corinthians"],
		["1979-vasco-vice"]
	],
	pedrinho: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco",
			"2007-santos-vice"
		],
		["1999-palmeiras-lib"],
		["2017-corinthians"],
		["1980-atletico-mg-vice"]
	],
	"pedro rocha": [[
		"1971-sao-paulo-vice",
		"1973-sao-paulo-vice",
		"1977-sao-paulo"
	], ["2017-gremio-lib"]],
	pepe: [["1962-santos-lib", "1963-santos-lib"], ["2020-flamengo", "2023-gremio-vice"]],
	pereira: [
		["1988-bahia"],
		["2002-santos", "2004-santos"],
		["2008-gremio-vice"]
	],
	rafael: [
		["1985-coritiba"],
		["2011-santos-lib"],
		[
			"2010-cruzeiro-vice",
			"2013-cruzeiro",
			"2014-cruzeiro",
			"2021-atletico-mg"
		]
	],
	"rafael marques": [["2012-atletico-mg-vice", "2013-atletico-mg-lib"], ["2016-palmeiras"]],
	rafinha: [["2012-fluminense"], ["2019-flamengo"]],
	ramon: [
		[
			"1997-vasco",
			"1998-vasco-lib",
			"2000-vasco"
		],
		["2011-corinthians", "2012-corinthians-lib"],
		["1979-vasco-vice"]
	],
	renan: [
		["2005-sao-paulo-lib"],
		[
			"2005-internacional-vice",
			"2006-internacional-lib",
			"2010-internacional-lib"
		],
		["2021-palmeiras-lib"]
	],
	renato: [
		["1971-atletico-mg"],
		["1978-guarani"],
		["1988-bahia"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos",
			"2016-santos-vice"
		],
		["1981-sao-paulo-vice"]
	],
	rene: [
		["1984-fluminense"],
		[
			"2018-flamengo-vice",
			"2019-flamengo",
			"2020-flamengo",
			"2021-flamengo-vice",
			"2022-internacional-vice"
		],
		["1992-botafogo-vice"]
	],
	rodriguinho: [
		["2001-athletico-pr"],
		["2010-fluminense"],
		["2015-corinthians", "2017-corinthians"]
	],
	roger: [
		["1992-flamengo"],
		["1995-gremio-lib", "1996-gremio"],
		["2005-corinthians", "2010-cruzeiro-vice"],
		["2005-sao-paulo-lib"]
	],
	rogerio: [
		["1979-internacional"],
		["1987-sport"],
		["1997-palmeiras-vice", "1999-palmeiras-lib"],
		["2002-corinthians-vice"]
	],
	ronaldo: [
		["1971-atletico-mg"],
		["1972-palmeiras", "1973-palmeiras"],
		["1988-bahia"],
		["1995-santos-vice"],
		["1998-cruzeiro-vice"]
	],
	sandro: [
		["1988-bahia"],
		["2009-internacional-vice", "2010-internacional-lib"],
		["1997-palmeiras-vice"]
	],
	souza: [
		["2001-athletico-pr"],
		[
			"2005-sao-paulo-lib",
			"2006-sao-paulo",
			"2007-sao-paulo",
			"2008-sao-paulo"
		],
		["2013-cruzeiro"],
		["1994-corinthians-vice"],
		["2008-gremio-vice"],
		["2013-gremio-vice", "2014-sao-paulo-vice"]
	],
	vicente: [["1981-gremio"], ["1985-coritiba"]],
	vitinho: [[
		"2018-flamengo-vice",
		"2019-flamengo",
		"2020-flamengo",
		"2021-flamengo-vice"
	], ["2024-botafogo"]],
	vitor: [
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib"
		],
		[
			"1980-flamengo",
			"1981-flamengo-lib",
			"1982-flamengo",
			"1983-flamengo"
		],
		[
			"1991-sao-paulo",
			"1992-sao-paulo-lib",
			"1993-sao-paulo-lib",
			"1998-vasco-lib"
		],
		["1998-cruzeiro-vice"]
	],
	wagner: [
		["1994-palmeiras", "1997-palmeiras-vice"],
		["1995-botafogo"],
		["2012-fluminense"],
		["2000-sao-caetano-vice", "2001-sao-caetano-vice"]
	],
	wallace: [["2011-corinthians", "2012-corinthians-lib"], ["2012-fluminense"]],
	walter: [["2009-internacional-vice", "2010-internacional-lib"], ["2015-corinthians", "2017-corinthians"]],
	washington: [["1984-fluminense"], ["2004-athletico-pr-vice", "2010-fluminense"]],
	wellington: [["2002-santos"], ["2008-sao-paulo", "2014-sao-paulo-vice"]],
	wesley: [
		[
			"2020-palmeiras-lib",
			"2021-palmeiras-lib",
			"2022-palmeiras"
		],
		["2025-flamengo"],
		["2007-santos-vice"]
	],
	william: [
		["1989-vasco"],
		[
			"2002-santos",
			"2003-santos-vice",
			"2004-santos"
		],
		["1992-botafogo-vice"]
	],
	wilson: [["1990-corinthians", "1994-corinthians-vice"], ["2005-internacional-vice", "2006-internacional-lib"]],
	zanata: [["1974-vasco"], ["1988-bahia"]],
	"ze carlos": [
		["1972-palmeiras", "1973-palmeiras"],
		[
			"1974-cruzeiro-vice",
			"1975-cruzeiro-vice",
			"1976-cruzeiro-lib"
		],
		["1978-guarani"],
		["1985-coritiba"],
		["1988-bahia"],
		["1973-sao-paulo-vice"]
	],
	"ze maria": [
		["1971-atletico-mg"],
		["1976-internacional"],
		["1976-corinthians-vice"],
		["1996-portuguesa-vice"]
	],
	"ze roberto": [["2009-flamengo"], [
		"1996-portuguesa-vice",
		"2007-santos-vice",
		"2013-gremio-vice",
		"2016-palmeiras"
	]],
	zico: [[
		"1980-flamengo",
		"1981-flamengo-lib",
		"1982-flamengo",
		"1983-flamengo"
	], ["1987-sport"]]
};
function rerollBudget(encyclopedia, paid) {
	return {
		total: (encyclopedia ? 1 : 3) + (paid ? 1 : 0),
		adGated: 0
	};
}
var POT_PICKS = [
	2,
	4,
	3,
	2
];
var CUP_POT_PICKS = [
	3,
	4,
	2,
	2
];
var LIBERTADORES_POT_PICKS = [
	4,
	4,
	2,
	1
];
function potPicksFor(mode) {
	if (mode === "libertadores") return LIBERTADORES_POT_PICKS;
	return mode === "copadobrasil" || mode === "facup" || mode === "worldcup" || mode === "euro" ? CUP_POT_PICKS : POT_PICKS;
}
function splitPots(squads) {
	const sorted = squads.map((squad, index) => ({
		squad,
		index,
		overall: squadRatings(squad).overall
	})).sort((a, b) => a.overall - b.overall || a.index - b.index).map(({ squad }) => squad);
	const pots = [
		[],
		[],
		[],
		[]
	];
	const per = Math.max(1, Math.ceil(sorted.length / 4));
	sorted.forEach((s, i) => pots[Math.min(3, Math.floor(i / per))].push(s));
	return pots;
}
function buildPotSchedule(rng, potPicks = POT_PICKS) {
	const schedule = [];
	potPicks.forEach((count, pot) => {
		for (let i = 0; i < count; i++) schedule.push(pot);
	});
	return shuffle(schedule, rng);
}
function buildStarsDeck(tiers, rng, minimumSquads) {
	const elite = [...tiers[3], ...tiers[2]];
	const fallbackNeeded = Math.max(0, minimumSquads - elite.length);
	const strongTierThree = fallbackNeeded > 0 ? tiers[1].slice(-fallbackNeeded) : [];
	const remaining = Math.max(0, fallbackNeeded - strongTierThree.length);
	return shuffle([
		...elite,
		...strongTierThree,
		...remaining > 0 ? tiers[0].slice(-remaining) : []
	], rng);
}
function openSlotIndices(picks) {
	return picks.map((p, i) => p === null ? i : -1).filter((i) => i >= 0);
}
var norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
var POSITIONS_IDENTITY = {
	groups: homonyms_default$2,
	aliases: playerAliases_default
};
var V8_LEGACY_IDENTITY = {
	groups: homonyms_default$1,
	aliases: POSITIONS_IDENTITY.aliases
};
var V7_IDENTITY = {
	groups: homonyms_default,
	aliases: {}
};
function withIdentityOverlay(base, overlay) {
	const aliases = { ...base.aliases };
	for (const [squadId, names] of Object.entries(overlay.aliases)) aliases[squadId] = {
		...Object.hasOwn(base.aliases, squadId) ? base.aliases[squadId] : {},
		...names
	};
	return {
		groups: {
			...base.groups,
			...overlay.groups
		},
		aliases
	};
}
var BUNDESLIGA_HISTORY_MAPS = withIdentityOverlay(POSITIONS_IDENTITY, identity_default$1);
var SUDAMERICANA_EXPANSION_MAPS = withIdentityOverlay(V8_LEGACY_IDENTITY, identity_default);
function identityMaps(engineVersion, catalogRevision) {
	if (engineVersion === 7) return V7_IDENTITY;
	if (usesBundesligaHistoryCatalog(catalogRevision, engineVersion)) return BUNDESLIGA_HISTORY_MAPS;
	if (usesSudamericanaExpansionCatalog(catalogRevision, engineVersion)) return SUDAMERICANA_EXPANSION_MAPS;
	return usesPositionCatalog(catalogRevision, engineVersion) ? POSITIONS_IDENTITY : V8_LEGACY_IDENTITY;
}
function canonicalIdentity(maps, name, squadId) {
	const key = norm(name);
	const aliases = maps.aliases;
	const alias = Object.hasOwn(aliases, squadId) && Object.hasOwn(aliases[squadId], key) ? aliases[squadId][key] : null;
	return alias ? {
		key: norm(alias.name),
		squadId: alias.squadId
	} : {
		key,
		squadId
	};
}
function personKeyIn(maps, name, squadId) {
	const identity = canonicalIdentity(maps, name, squadId);
	const k = identity.key;
	const groups = maps.groups[k];
	if (!groups) return k;
	const idx = groups.findIndex((g) => g.includes(identity.squadId));
	return idx >= 0 ? `${k}#${idx}` : `${k}#${identity.squadId}`;
}
function knownHomonymGroup(maps, player) {
	const identity = canonicalIdentity(maps, player.name, player.squadId);
	const index = maps.groups[identity.key]?.findIndex((group) => group.includes(identity.squadId)) ?? -1;
	return index >= 0 ? index : null;
}
function draftPlayersConflict(maps, candidate, existing) {
	if (personKeyIn(maps, candidate.name, candidate.squadId) === personKeyIn(maps, existing.name, existing.squadId)) return true;
	if (canonicalIdentity(maps, candidate.name, candidate.squadId).key !== canonicalIdentity(maps, existing.name, existing.squadId).key) return false;
	return knownHomonymGroup(maps, candidate) === null || knownHomonymGroup(maps, existing) === null;
}
function alreadyPicked(maps, picks, player, squadId, blockedPlayers = []) {
	const candidate = {
		name: player.name,
		squadId
	};
	return blockedPlayers.some((blocked) => draftPlayersConflict(maps, candidate, blocked)) || picks.some((pick) => pick !== null && draftPlayersConflict(maps, candidate, pick));
}
function eligibleSlotsFor(player, state) {
	if (alreadyPicked(identityMaps(state.engineVersion, state.catalogRevision), state.picks, player, state.current.id, state.blockedPlayers)) return [];
	return openSlotIndices(state.picks).filter((i) => player.pos.includes(state.formation.slots[i].pos));
}
function squadHasFit(squad, formation, picks, blockedPlayers = [], engineVersion = 8, catalogRevision) {
	return squadHasFitIn(identityMaps(engineVersion, catalogRevision), squad, formation, picks, blockedPlayers);
}
function squadHasFitIn(maps, squad, formation, picks, blockedPlayers = []) {
	const open = picks.map((p, i) => p === null ? formation.slots[i].pos : null).filter(Boolean);
	return squad.players.some((pl) => !alreadyPicked(maps, picks, pl, squad.id, blockedPlayers) && pl.pos.some((pos) => open.includes(pos)));
}
function findNextDraftSquad(maps, deck, from, formation, picks, skipped, blockedPlayers = [], excludedSquads = new Set(picks.flatMap((pick) => pick ? [pick.squadId] : []))) {
	if (deck.length === 0) return null;
	const start = (from % deck.length + deck.length) % deck.length;
	for (let offset = 0; offset < deck.length; offset++) {
		const pos = (start + offset) % deck.length;
		const squad = deck[pos];
		if (excludedSquads.has(squad.id)) continue;
		if (!squadHasFitIn(maps, squad, formation, picks, blockedPlayers)) {
			if (!skipped.includes(squad.id)) skipped.push(squad.id);
			continue;
		}
		return {
			squad,
			pos
		};
	}
	return null;
}
function drawScheduledSquad(maps, pots, potPos, requestedPot, formation, picks, skipped, blockedPlayers = []) {
	const nextPotPos = [...potPos];
	const order = [...new Set([
		requestedPot,
		3,
		2,
		1,
		0
	])];
	for (const pot of order) {
		const next = findNextDraftSquad(maps, pots[pot] ?? [], (nextPotPos[pot] ?? -1) + 1, formation, picks, skipped, blockedPlayers);
		if (!next) continue;
		nextPotPos[pot] = next.pos;
		return {
			squad: next.squad,
			pot,
			potPos: nextPotPos
		};
	}
	return null;
}
function pickedPlayerFromSquad(squad, player, overall = player.overall) {
	return {
		name: player.name,
		overall,
		squadId: squad.id,
		club: squad.club,
		year: squad.year,
		title: squad.title,
		colors: squad.colors,
		legacy: player.facts.legado
	};
}
function dailyDuelChoice(squads, duel, side) {
	const ref = duel[side];
	const squad = squads.find((candidate) => candidate.id === ref.squadId);
	if (!squad) throw new Error(`Daily Duel ${side}: missing squad ${ref.squadId}`);
	const source = squad.players.find((candidate) => candidate.name === ref.playerName);
	if (!source) throw new Error(`Daily Duel ${side}: missing player ${ref.playerName} in ${ref.squadId}`);
	return {
		picked: pickedPlayerFromSquad(squad, source, ref.overall),
		player: {
			...source,
			overall: ref.overall
		}
	};
}
function startDraftInternal(squads, formation, rng, rerolls, stars, potPicks, adGated, engineVersion, catalogRevision, duel) {
	const maps = identityMaps(engineVersion, catalogRevision);
	const tiers = splitPots(squads).map((p) => shuffle(p, rng));
	const n = formation.slots.length;
	const pots = stars ? [buildStarsDeck(tiers, rng, n)] : tiers;
	const potSchedule = stars ? new Array(n).fill(0) : buildPotSchedule(rng, potPicks);
	const picks = formation.slots.map(() => null);
	const skipped = [];
	const potPos = stars ? [-1] : [
		-1,
		-1,
		-1,
		-1
	];
	if (duel) {
		if (!stars) {
			const zebraIndex = potSchedule.indexOf(0);
			if (zebraIndex < 0) throw new Error("Daily Duel requires a zebra draft slot");
			const [zebra] = potSchedule.splice(zebraIndex, 1);
			potSchedule.unshift(zebra);
		}
		const A = dailyDuelChoice(squads, duel, "A");
		const B = dailyDuelChoice(squads, duel, "B");
		return {
			formation,
			pots,
			potPos,
			potSchedule,
			pot: 0,
			stars,
			current: {
				id: `daily-duel-${duel.dayIndex}`,
				year: Number(dailyDuelDateForDayIndex(duel.dayIndex).slice(0, 4)),
				club: `${A.picked.club} × ${B.picked.club}`,
				shortName: "DUEL",
				title: {
					pt: "Duelo diário",
					en: "Daily Duel",
					es: "Duelo diario"
				},
				titleType: "guest",
				league: duel.pool,
				colors: {
					primary: A.picked.colors.primary,
					secondary: B.picked.colors.primary
				},
				curiosity: {
					pt: "Escolha um lado.",
					en: "Choose a side.",
					es: "Elige un lado."
				},
				players: [A.player, B.player]
			},
			rerolls: 0,
			rerollsTotal: 0,
			adGated,
			picks,
			skipped,
			dailyDuel: {
				dayIndex: duel.dayIndex,
				A: A.picked,
				B: B.picked,
				restoreRerolls: rerolls
			},
			engineVersion,
			...catalogRevision !== void 0 ? { catalogRevision } : {}
		};
	}
	const first = drawScheduledSquad(maps, pots, potPos, potSchedule[0], formation, picks, skipped);
	if (!first) throw new Error("No draft squad can fill the selected formation");
	return {
		formation,
		pots,
		potPos: first.potPos,
		potSchedule,
		pot: first.pot,
		stars,
		current: first.squad,
		rerolls,
		rerollsTotal: rerolls,
		adGated,
		picks,
		skipped,
		engineVersion,
		...catalogRevision !== void 0 ? { catalogRevision } : {}
	};
}
function startDraft(squads, formation, rng, rerolls = 3, stars = false, potPicks = POT_PICKS, adGated = 0, engineVersion = 8, catalogRevision) {
	return startDraftInternal(squads, formation, rng, rerolls, stars, potPicks, adGated, engineVersion, catalogRevision);
}
function startDailyDuelDraft(squads, formation, rng, duel, rerolls = 3, stars = false, potPicks = POT_PICKS, adGated = 0, engineVersion = 8, catalogRevision) {
	return startDraftInternal(squads, formation, rng, rerolls, stars, potPicks, adGated, engineVersion, catalogRevision, duel);
}
function pickPlayer(state, player, slotIndex) {
	const picks = [...state.picks];
	const pendingDuel = state.dailyDuel && !state.dailyDuel.selected ? state.dailyDuel : void 0;
	let dailyDuel = state.dailyDuel;
	let blockedPlayers = state.blockedPlayers;
	let rerolls = state.rerolls;
	let rerollsTotal = state.rerollsTotal;
	if (pendingDuel) {
		const choiceIndex = state.current.players.indexOf(player);
		if (choiceIndex !== 0 && choiceIndex !== 1) throw new Error("Daily Duel choice must be player A or B");
		const selected = choiceIndex === 0 ? "A" : "B";
		const unchosen = selected === "A" ? "B" : "A";
		picks[slotIndex] = pendingDuel[selected];
		blockedPlayers = [...state.blockedPlayers ?? [], {
			name: pendingDuel[unchosen].name,
			squadId: pendingDuel[unchosen].squadId
		}];
		dailyDuel = {
			...pendingDuel,
			selected
		};
		rerolls = pendingDuel.restoreRerolls;
		rerollsTotal = pendingDuel.restoreRerolls;
	} else picks[slotIndex] = pickedPlayerFromSquad(state.current, player);
	if (picks.every((p) => p !== null)) return {
		...state,
		picks,
		blockedPlayers,
		dailyDuel,
		rerolls,
		rerollsTotal
	};
	const requestedPot = state.potSchedule[picks.filter((p) => p !== null).length];
	const skipped = [...state.skipped];
	const next = drawScheduledSquad(identityMaps(state.engineVersion, state.catalogRevision), state.pots, state.potPos, requestedPot, state.formation, picks, skipped, blockedPlayers);
	if (!next) throw new Error("Draft pool exhausted before the formation was complete");
	return {
		...state,
		picks,
		current: next.squad,
		pot: next.pot,
		potPos: next.potPos,
		skipped,
		blockedPlayers,
		dailyDuel,
		rerolls,
		rerollsTotal
	};
}
function reroll(state) {
	if (state.dailyDuel && !state.dailyDuel.selected) return state;
	if (state.rerolls <= 0) return state;
	const skipped = [...state.skipped];
	const potPos = [...state.potPos];
	const excluded = new Set(state.picks.flatMap((pick) => pick ? [pick.squadId] : []));
	excluded.add(state.current.id);
	const next = findNextDraftSquad(identityMaps(state.engineVersion, state.catalogRevision), state.pots[state.pot], state.potPos[state.pot] + 1, state.formation, state.picks, skipped, state.blockedPlayers, excluded);
	if (!next) return state;
	potPos[state.pot] = next.pos;
	return {
		...state,
		current: next.squad,
		potPos,
		skipped,
		rerolls: state.rerolls - 1
	};
}
function isDraftDone(state) {
	return state.picks.every((p) => p !== null);
}
//#endregion
//#region src/engine/draftSwap.ts
/** The positions of a signed player, read from the squad he was signed from. Null when that squad is not in the draft's decks. */
function draftPickPositions(state, pick) {
	const player = (state.current.id === pick.squadId ? state.current : state.pots.flat().find((squad) => squad.id === pick.squadId))?.players.find((candidate) => candidate.name === pick.name);
	return player ? player.pos : null;
}
function pickPositions(state) {
	return state.picks.map((pick) => pick ? draftPickPositions(state, pick) : null);
}
function draftMoveAllowed(state, positions, from, to) {
	if (from === to) return false;
	const slots = state.formation.slots;
	const moving = state.picks[from];
	if (!moving || !slots[to]) return false;
	const movingPos = positions[from];
	if (!movingPos || !movingPos.includes(slots[to].pos)) return false;
	if (state.picks[to]) {
		const otherPos = positions[to];
		return !!otherPos && otherPos.includes(slots[from].pos);
	}
	const picks = [...state.picks];
	picks[to] = moving;
	picks[from] = null;
	return squadHasFit(state.current, state.formation, picks, state.blockedPlayers, state.engineVersion);
}
var duelWaits = (state) => !!state.dailyDuel && !state.dailyDuel.selected;
function targetsOf(state, positions, from) {
	if (!state.picks[from]) return [];
	return state.formation.slots.map((_, index) => index).filter((to) => draftMoveAllowed(state, positions, from, to));
}
/** The slots that take the player signed for `from`: a slot whose player can come back, or an open one he can hold. */
function draftSwapTargets(state, from) {
	if (!state.picks[from] || duelWaits(state)) return [];
	return targetsOf(state, pickPositions(state), from);
}
/** The draft with the players of the two slots exchanged. An illegal move returns the same state. */
function swapDraftSlots(state, from, to) {
	if (!draftSwapTargets(state, from).includes(to)) return state;
	const picks = [...state.picks];
	picks[from] = state.picks[to];
	picks[to] = state.picks[from];
	return {
		...state,
		picks
	};
}
//#endregion
//#region src/data/clubWorldCupPool.ts
var INTERCONTINENTAL_FINALS = [
	[
		1960,
		"1960-real-madrid",
		"1960-penarol-lib"
	],
	[
		1961,
		"1961-penarol-lib",
		"1961-benfica"
	],
	[
		1962,
		"1962-santos-lib",
		"1962-benfica"
	],
	[
		1963,
		"1963-santos-lib",
		"1963-milan"
	],
	[
		1964,
		"1964-inter-milan",
		"1964-independiente-lib"
	],
	[
		1965,
		"1965-inter-milan",
		"1965-independiente-lib"
	],
	[
		1966,
		"1966-penarol-lib",
		"1966-real-madrid"
	],
	[
		1967,
		"1967-racing-club-lib",
		"1967-celtic"
	],
	[
		1968,
		"1968-estudiantes-de-la-plata-lib",
		"1968-man-united"
	],
	[
		1969,
		"1969-milan",
		"1969-estudiantes-de-la-plata-lib"
	],
	[
		1970,
		"1970-feyenoord",
		"1970-estudiantes-de-la-plata-lib"
	],
	[
		1971,
		"1971-nacional-lib",
		"1971-panathinaikos"
	],
	[
		1972,
		"1972-ajax",
		"1972-independiente-lib"
	],
	[
		1973,
		"1973-independiente-lib",
		"1973-juventus"
	],
	[
		1974,
		"1974-atletico-madrid",
		"1974-independiente-lib"
	],
	[
		1976,
		"1976-bayern-munich",
		"1976-cruzeiro-lib"
	],
	[
		1977,
		"1977-boca-juniors-lib",
		"1977-borussia-monchengladbach"
	],
	[
		1979,
		"1979-olimpia-lib",
		"1979-malmo-ff"
	],
	[
		1980,
		"1980-nacional-lib",
		"1980-nottm-forest"
	],
	[
		1981,
		"1981-flamengo-lib",
		"1981-liverpool"
	],
	[
		1982,
		"1982-penarol-lib",
		"1982-aston-villa"
	],
	[
		1983,
		"1983-gremio-lib",
		"1983-hamburg"
	],
	[
		1984,
		"1984-independiente-lib",
		"1984-liverpool"
	],
	[
		1985,
		"1985-juventus",
		"1985-argentinos-juniors-lib"
	],
	[
		1986,
		"1986-river-plate-lib",
		"1986-steaua-bucuresti"
	],
	[
		1987,
		"1987-porto",
		"1987-penarol-lib"
	],
	[
		1988,
		"1988-nacional-lib",
		"1988-psv-eindhoven"
	],
	[
		1989,
		"1989-milan",
		"1989-atletico-nacional-lib"
	],
	[
		1990,
		"1990-milan",
		"1990-olimpia-lib"
	],
	[
		1991,
		"1991-red-star-belgrade",
		"1991-colo-colo-lib"
	],
	[
		1992,
		"1992-sao-paulo-lib",
		"1992-barcelona"
	],
	[
		1993,
		"1993-sao-paulo-lib",
		"1993-milan"
	],
	[
		1994,
		"1994-velez-sarsfield-lib",
		"1994-milan"
	],
	[
		1995,
		"1995-ajax",
		"1995-gremio-lib"
	],
	[
		1996,
		"1996-juventus",
		"1996-river-plate-lib"
	],
	[
		1997,
		"1997-borussia-dortmund",
		"1997-cruzeiro-lib"
	],
	[
		1998,
		"1998-real-madrid",
		"1998-vasco-lib"
	],
	[
		1999,
		"1999-man-united",
		"1999-palmeiras-lib"
	],
	[
		2e3,
		"2000-boca-juniors-lib",
		"2000-real-madrid"
	],
	[
		2001,
		"2001-bayern-munich",
		"2001-boca-juniors-lib"
	],
	[
		2002,
		"2002-real-madrid",
		"2002-olimpia-lib"
	],
	[
		2003,
		"2003-boca-juniors-lib",
		"2003-milan"
	],
	[
		2004,
		"2004-porto",
		"2004-once-caldas-lib"
	]
];
var FIFA_CLUB_WORLD_CUP_FINALS = [
	[
		2e3,
		"clubworldcup-2000-corinthians",
		"2000-vasco"
	],
	[
		2005,
		"2005-sao-paulo-lib",
		"2005-liverpool"
	],
	[
		2006,
		"2006-internacional-lib",
		"2006-barcelona"
	],
	[
		2007,
		"2007-milan",
		"2007-boca-juniors-lib"
	],
	[
		2008,
		"2008-man-united",
		"2008-ldu-quito-lib"
	],
	[
		2009,
		"2009-barcelona",
		"2009-estudiantes-de-la-plata-lib"
	],
	[
		2010,
		"2010-inter-milan",
		"clubworldcup-2010-tp-mazembe"
	],
	[
		2011,
		"2011-barcelona",
		"2011-santos-lib"
	],
	[
		2012,
		"2012-corinthians-lib",
		"2012-chelsea"
	],
	[
		2013,
		"2013-bayern-munich",
		"clubworldcup-2013-raja-casablanca"
	],
	[
		2014,
		"2014-real-madrid",
		"2014-san-lorenzo-lib"
	],
	[
		2015,
		"2015-barcelona",
		"2015-river-plate-lib"
	],
	[
		2016,
		"2016-real-madrid",
		"clubworldcup-2016-kashima-antlers"
	],
	[
		2017,
		"2017-real-madrid",
		"2017-gremio-lib"
	],
	[
		2018,
		"2018-real-madrid",
		"clubworldcup-2018-al-ain"
	],
	[
		2019,
		"2019-liverpool",
		"2019-flamengo"
	],
	[
		2020,
		"2020-bayern-munich",
		"clubworldcup-2020-tigres-uanl"
	],
	[
		2021,
		"2021-chelsea",
		"2021-palmeiras-lib"
	],
	[
		2022,
		"2022-real-madrid",
		"clubworldcup-2022-al-hilal"
	],
	[
		2023,
		"2023-man-city",
		"2023-fluminense-lib"
	],
	[
		2025,
		"clubworldcup-2025-chelsea",
		"2025-paris-saint-germain"
	]
];
var FIFA_INTERCONTINENTAL_CUP_FINALS = [[
	2024,
	"2024-real-madrid",
	"clubworldcup-2024-pachuca"
], [
	2025,
	"2025-paris-saint-germain",
	"2025-flamengo"
]];
var HISTORIC_FIFA_CLUB_WORLD_CUP_CAMPAIGNS = [
	{
		tournament: "fifa-club-world-cup",
		edition: 2e3,
		result: "fourth-place",
		squadId: "2000-real-madrid"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2010,
		result: "third-place",
		squadId: "2010-internacional-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2013,
		result: "third-place",
		squadId: "2013-atletico-mg-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2016,
		result: "third-place",
		squadId: "2016-atletico-nacional-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2018,
		result: "third-place",
		squadId: "2018-river-plate-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2020,
		result: "fourth-place",
		squadId: "2020-palmeiras-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2022,
		result: "third-place",
		squadId: "2022-flamengo-lib"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2025,
		result: "quarterfinal",
		squadId: "2025-palmeiras-vice"
	},
	{
		tournament: "fifa-club-world-cup",
		edition: 2025,
		result: "round-of-16",
		squadId: "2025-flamengo"
	}
];
function finalCampaigns(tournament, finals) {
	return finals.flatMap(([edition, championSquadId, runnerUpSquadId]) => [{
		tournament,
		edition,
		result: "champion",
		squadId: championSquadId
	}, {
		tournament,
		edition,
		result: "runner-up",
		squadId: runnerUpSquadId
	}]);
}
var CLUB_WORLD_CUP_CAMPAIGNS = [
	...finalCampaigns("intercontinental-cup", INTERCONTINENTAL_FINALS),
	...finalCampaigns("fifa-club-world-cup", FIFA_CLUB_WORLD_CUP_FINALS),
	...finalCampaigns("fifa-intercontinental-cup", FIFA_INTERCONTINENTAL_CUP_FINALS),
	...HISTORIC_FIFA_CLUB_WORLD_CUP_CAMPAIGNS
];
[...new Set(CLUB_WORLD_CUP_CAMPAIGNS.map((campaign) => campaign.squadId))].length;
var SUDAMERICANA_CAMPAIGNS = [
	[
		2002,
		"2002-san-lorenzo-de-almagro-lib",
		"2002-atletico-nacional-sula"
	],
	[
		2003,
		"2003-cienciano-lib",
		"2003-river-plate-sula"
	],
	[
		2004,
		"2004-boca-juniors-lib",
		"2004-bolivar-sula"
	],
	[
		2005,
		"2005-boca-juniors-lib",
		"2005-pumas-unam-sula"
	],
	[
		2006,
		"2006-pachuca-sula",
		"2006-colo-colo-sula"
	],
	[
		2007,
		"2007-arsenal-de-sarandi-lib",
		"2007-america-sula"
	],
	[
		2008,
		"2008-internacional-sula",
		"2008-estudiantes-de-la-plata-sula"
	],
	[
		2009,
		"2009-ldu-quito-lib",
		"2009-fluminense-sula"
	],
	[
		2010,
		"2010-independiente-lib",
		"2010-goias-sula"
	],
	[
		2011,
		"2011-universidad-de-chile-lib",
		"2011-ldu-quito-sula"
	],
	[
		2012,
		"2012-sao-paulo-sula",
		"2012-tigre-sula"
	],
	[
		2013,
		"2013-lanus-sula",
		"2013-ponte-preta-sula"
	],
	[
		2014,
		"2014-river-plate-lib",
		"2014-atletico-nacional-sula"
	],
	[
		2015,
		"2015-independiente-santa-fe-lib",
		"2015-huracan-sula"
	],
	[
		2016,
		"2016-chapecoense-sula",
		"2016-atletico-nacional-lib"
	],
	[
		2017,
		"2017-independiente-sula",
		"2017-flamengo-sula"
	],
	[
		2018,
		"2018-athletico-pr-sula",
		"2018-junior-sula"
	],
	[
		2019,
		"2019-independiente-del-valle-lib",
		"2019-colon-lib"
	],
	[
		2020,
		"2020-defensa-y-justicia-lib",
		"2020-lanus-lib"
	],
	[
		2021,
		"2021-athletico-pr-sula",
		"2021-red-bull-bragantino-sula"
	],
	[
		2022,
		"2022-independiente-del-valle-sula",
		"2022-sao-paulo-sula"
	],
	[
		2023,
		"2023-ldu-quito-sula",
		"2023-fortaleza-sula"
	],
	[
		2024,
		"2024-racing-club-lib",
		"2024-cruzeiro-sula"
	],
	[
		2025,
		"2025-lanus-sula",
		"2025-atletico-mg-sula"
	]
].flatMap(([edition, champion, runnerUp]) => [{
	edition,
	result: "champion",
	squadId: champion
}, {
	edition,
	result: "runner-up",
	squadId: runnerUp
}]);
[...new Set(SUDAMERICANA_CAMPAIGNS.map((campaign) => campaign.squadId))].length;
`${BUNDESLIGA_POSITIONS_CATALOG_REVISION}`;
//#endregion
//#region src/multiplayer.ts
var MULTIPLAYER_SCORER_ROWS_MAX = 720;
var MULTIPLAYER_ASSIST_ROWS_MAX = 720;
var MULTIPLAYER_DEFAULT_FORMATION_ID = "4-3-3";
var MULTIPLAYER_FORMATION_IDS = new Set(FORMATIONS.map((formation) => formation.id));
function isWorldCupMultiplayerCompetition(competition) {
	return competition === "worldcup" || competition === "worldcup2026";
}
/**
* A league phase followed by a knockout (the 'knockout2002' mode): the 2002 Brasileirão room, and the
* Liga MX, Argentina and MLS rooms, which play the format of their league row (src/engine/leagues.ts).
*/
function isLeagueKnockoutMultiplayerCompetition(competition) {
	return competition !== "weekend" && multiplayerCompetitionConfig(competition).mode === "knockout2002";
}
function isRoundRobinMultiplayerCompetition(competition) {
	return competition === "brasileirao" || competition === "brasileirao2026" || competition === "english" || competition === "bundesliga" || competition === "seriea" || competition === "ligue1";
}
function multiplayerCompetitionConfig(competition) {
	if (competition === "weekend") return {
		league: "brasileirao",
		mode: "copadobrasil"
	};
	if (competition === "worldcup") return {
		league: "selecoes",
		mode: "worldcup"
	};
	if (competition === "worldcup2026") return {
		league: "wc2026",
		mode: "worldcup"
	};
	if (competition === "brasileirao_knockout") return {
		league: "brasileirao",
		mode: "knockout2002"
	};
	if (competition === "copadobrasil") return {
		league: "brasileirao",
		mode: "copadobrasil"
	};
	if (competition === "brasileirao2026") return {
		league: "brasileirao2026",
		mode: "roundRobin"
	};
	if (competition === "english") return {
		league: "english",
		mode: "roundRobin"
	};
	if (competition === "bundesliga") return {
		league: "bundesliga",
		mode: "roundRobin"
	};
	if (competition === "seriea") return {
		league: "seriea",
		mode: "roundRobin"
	};
	if (competition === "ligue1") return {
		league: "ligue1",
		mode: "roundRobin"
	};
	if (competition === "ligamx") return {
		league: "ligamx",
		mode: "knockout2002"
	};
	if (competition === "argentina") return {
		league: "argentina",
		mode: "knockout2002"
	};
	if (competition === "mls") return {
		league: "mls",
		mode: "knockout2002"
	};
	if (competition === "champions") return {
		league: "champions",
		mode: "champions"
	};
	if (competition === "libertadores") return {
		league: "libertadores",
		mode: "libertadores"
	};
	if (competition === "euro") return {
		league: "euro",
		mode: "euro"
	};
	if (competition === "copaamerica") return {
		league: "copaamerica",
		mode: "copaamerica"
	};
	if (competition === "clubworldcup") return {
		league: "clubworldcup",
		mode: "clubworldcup"
	};
	if (competition === "sudamericana") return {
		league: "sudamericana",
		mode: "sudamericana"
	};
	return {
		league: "brasileirao",
		mode: "roundRobin"
	};
}
function multiplayerRoomFormationId(room) {
	const id = room.settings?.formationId;
	return id && MULTIPLAYER_FORMATION_IDS.has(id) ? id : MULTIPLAYER_DEFAULT_FORMATION_ID;
}
function multiplayerPlayerFormationId(player, fallbackRoom) {
	const id = player?.formation_id;
	if (id && MULTIPLAYER_FORMATION_IDS.has(id)) return id;
	return fallbackRoom ? multiplayerRoomFormationId(fallbackRoom) : MULTIPLAYER_DEFAULT_FORMATION_ID;
}
function deriveMultiplayerDraftSeed(roomSeed, slotNumber) {
	return (roomSeed >>> 0 ^ Math.imul(slotNumber + 1, 2654435761)) >>> 0;
}
function sortMultiplayerScorerRows(rows) {
	return rows.sort((a, b) => b.goals - a.goals || a.scorer.localeCompare(b.scorer) || a.playerName.localeCompare(b.playerName));
}
function sortMultiplayerAssistRows(rows) {
	return rows.sort((a, b) => b.assists - a.assists || a.scorer.localeCompare(b.scorer) || a.playerName.localeCompare(b.playerName));
}
//#endregion
//#region src/multiplayerDraft.ts
var WORLD_CUP_GROUP_COUNT$1 = 12;
var WORLD_CUP_GROUP_SIZE$1 = 4;
function sanitizeDraftTraceOps(value) {
	if (!Array.isArray(value) || value.length > 80) return null;
	const out = [];
	for (const op of value) {
		if (!Array.isArray(op)) return null;
		if (op[0] === "r" && op.length === 1) {
			out.push(["r"]);
			continue;
		}
		if (op[0] === "s" && op.length === 3 && Number.isInteger(op[1]) && Number.isInteger(op[2]) && op[1] >= 0 && op[2] >= 0) {
			out.push([
				"s",
				op[1],
				op[2]
			]);
			continue;
		}
		if (op[0] === "p" && Number.isInteger(op[1]) && Number.isInteger(op[2]) && op[1] >= 0 && op[2] >= 0) {
			out.push([
				"p",
				op[1],
				op[2]
			]);
			continue;
		}
		return null;
	}
	return out;
}
function isDraftTraceOpsPrefix(prefix, ops) {
	if (prefix.length > ops.length) return false;
	for (let i = 0; i < prefix.length; i++) if (prefix[i][0] !== ops[i][0] || prefix[i][1] !== ops[i][1] || prefix[i][2] !== ops[i][2]) return false;
	return true;
}
function replayDraftTraceOps(draft, ops, label) {
	let state = draft;
	if (ops.length > 80) return {
		ok: false,
		reason: `${label}:too-many-ops`
	};
	for (const op of ops) {
		if (op[0] === "r") {
			if (isDraftDone(state)) return {
				ok: false,
				reason: `${label}:reroll-after-complete`
			};
			if (state.rerolls <= 0) return {
				ok: false,
				reason: `${label}:reroll-budget`
			};
			state = reroll(state);
			continue;
		}
		if (op[0] === "s") {
			const moved = swapDraftSlots(state, op[1], op[2]);
			if (moved === state) return {
				ok: false,
				reason: `${label}:illegal-swap`
			};
			state = moved;
			continue;
		}
		if (isDraftDone(state)) return {
			ok: false,
			reason: `${label}:pick-after-complete`
		};
		const player = state.current.players[op[1]];
		if (!player) return {
			ok: false,
			reason: `${label}:player-index`
		};
		const slotIndex = op[2];
		if (!eligibleSlotsFor(player, state).includes(slotIndex)) return {
			ok: false,
			reason: `${label}:illegal-pick`
		};
		state = pickPlayer(state, player, slotIndex);
	}
	return {
		ok: true,
		draft: state
	};
}
function applyDraftTraceOps(draft, ops, label) {
	const replayed = replayDraftTraceOps(draft, ops, label);
	if (!replayed.ok) return replayed;
	if (!isDraftDone(replayed.draft)) return {
		ok: false,
		reason: `${label}:incomplete`
	};
	return replayed;
}
function activePlayerBySlot(players) {
	return new Map(players.filter((player) => player.draft_status !== "left").map((player) => [player.slot_number, player]));
}
function popSquad(decks, used) {
	for (const deck of decks) while (deck.length) {
		const squad = deck.shift();
		if (used.has(squad.id)) continue;
		used.add(squad.id);
		return squad;
	}
	return null;
}
function worldCupHistoricalSquads(room, players, pool) {
	const rng = mulberry32((room.seed >>> 0 ^ 1000000007) >>> 0);
	const pots = splitPots(pool).map((pot) => shuffle(pot, rng));
	const stars = room.settings?.stars === true;
	const decksByRow = stars ? [
		pots[3],
		pots[2],
		pots[3],
		pots[2]
	] : [
		pots[3],
		pots[2],
		pots[1],
		pots[0]
	];
	const fallbackDecks = stars ? [[
		...pots[3],
		...pots[2],
		...pots[1],
		...pots[0]
	]] : [[
		...pots[3],
		...pots[2],
		...pots[1],
		...pots[0]
	]];
	const groupFill = Array.from({ length: WORLD_CUP_GROUP_COUNT$1 }, () => 0);
	players.filter((player) => player.draft_status !== "left" && !player.is_cpu).sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id)).forEach((_, index) => {
		groupFill[index % WORLD_CUP_GROUP_COUNT$1] += 1;
	});
	const used = /* @__PURE__ */ new Set();
	const squads = [];
	for (let row = 0; row < WORLD_CUP_GROUP_SIZE$1; row++) {
		const openGroups = groupFill.filter((filled) => filled <= row).length;
		for (let i = 0; i < openGroups; i++) {
			const squad = popSquad([decksByRow[row], ...fallbackDecks], used);
			if (squad) squads.push(squad);
		}
	}
	return squads;
}
function historicalSquads(room, players, pool, count) {
	if (room.competition === "worldcup") return worldCupHistoricalSquads(room, players, pool).slice(0, count);
	const rng = mulberry32((room.seed >>> 0 ^ 521288629) >>> 0);
	const pots = splitPots(pool).map((pot) => shuffle(pot, rng));
	const used = /* @__PURE__ */ new Set();
	const squads = [];
	const decks = room.settings?.stars === true ? [pots[3], pots[2]] : [
		pots[3],
		pots[2],
		pots[1],
		pots[0]
	];
	while (squads.length < count) {
		const squad = popSquad(decks, used);
		if (!squad) break;
		squads.push(squad);
	}
	return squads;
}
function draftFromHistoricalSquad(slotNumber, squad, formation, catalogRevision) {
	const xi = xiEntries(squad, formation, catalogRevision);
	const displayNames = teamLabelLocalized(squad.club, squad.year);
	return {
		slotNumber,
		displayName: displayNames.en,
		displayNames,
		average: Math.round(ratingsFromXI(xi).overall),
		xi
	};
}
function buildCpuAutoDraftsFromPool(room, players, pool) {
	const playersBySlot = activePlayerBySlot(players);
	const openSlots = Array.from({ length: room.capacity }, (_, i) => i + 1).filter((slot) => !playersBySlot.get(slot) || playersBySlot.get(slot)?.is_cpu);
	const historicalBySlot = /* @__PURE__ */ new Map();
	historicalSquads(room, players, pool, openSlots.length).forEach((squad, index) => {
		historicalBySlot.set(openSlots[index], squad);
	});
	const fallbackBySlot = /* @__PURE__ */ new Map();
	historicalSquads(room, [], pool, room.capacity).forEach((squad, index) => {
		fallbackBySlot.set(index + 1, squad);
	});
	const drafts = [];
	for (let slot = 1; slot <= room.capacity; slot++) {
		const existing = playersBySlot.get(slot);
		const historical = existing && !existing.is_cpu ? fallbackBySlot.get(slot) : historicalBySlot.get(slot);
		if (!historical) throw new Error(`cpu-draft-failed:${slot}`);
		const formationId = existing && !existing.is_cpu ? multiplayerPlayerFormationId(existing, room) : multiplayerPlayerFormationId(null, room);
		const formation = FORMATIONS.find((f) => f.id === formationId) ?? FORMATIONS[0];
		const drafted = draftFromHistoricalSquad(slot, historical, formation, room.settings?.catalogRevision);
		const isHumanSeat = !!existing && !existing.is_cpu;
		drafts.push({
			slotNumber: slot,
			displayName: isHumanSeat ? existing.display_name : drafted.displayName,
			displayNames: isHumanSeat ? null : drafted.displayNames,
			average: drafted.average,
			xi: drafted.xi
		});
	}
	return drafts;
}
//#endregion
//#region src/engine/leagues.ts
var n = (pt, en, es) => ({
	pt,
	en,
	es
});
var LIGA_MX_FORMAT = {
	teams: 18,
	zones: 1,
	zoneLegs: 1,
	interzoneRounds: 0,
	qualifiersPerZone: 8,
	knockoutLegs: 2
};
var MLS_FORMAT = {
	teams: 30,
	zones: 2,
	zoneLegs: 2,
	interzoneRounds: 4,
	qualifiersPerZone: 8,
	knockoutLegs: 1
};
var ARGENTINA_FORMAT = {
	teams: 30,
	zones: 2,
	zoneLegs: 1,
	interzoneRounds: 1,
	qualifiersPerZone: 8,
	knockoutLegs: 1
};
var KNOCKOUT_ENTRY_STAGES = {
	2: "final",
	4: "semifinals",
	8: "quarterfinals",
	16: "round16"
};
function regularPhaseShape(format) {
	const { teams, zones, zoneLegs, interzoneRounds, qualifiersPerZone, knockoutLegs } = format;
	const zoneSize = teams / zones;
	const fail = (reason) => {
		throw new Error(`invalid regular phase format (${reason}): ${JSON.stringify(format)}`);
	};
	if (!Number.isInteger(teams) || teams < 2 || teams % 2 !== 0) fail("the field must be an even number of clubs");
	if (zones !== 1 && zones !== 2) fail("one or two zones");
	if (zoneLegs !== 1 && zoneLegs !== 2) fail("one or two meetings inside the zone");
	if (knockoutLegs !== 1 && knockoutLegs !== 2) fail("one or two legs in the knockout");
	if (!Number.isInteger(interzoneRounds) || interzoneRounds < 0) fail("interzone rounds must be a count");
	if (zones === 1 && interzoneRounds !== 0) fail("one table has no interzone rounds");
	if (zones === 2 && zoneSize % 2 !== 1) fail("a zone must have an odd number of clubs");
	if (zones === 2 && zoneLegs + interzoneRounds > zoneSize) fail("more interzone games than clubs in the other zone");
	const qualifiers = qualifiersPerZone * zones;
	if (!Number.isInteger(qualifiersPerZone) || qualifiersPerZone > zoneSize || !Object.hasOwn(KNOCKOUT_ENTRY_STAGES, qualifiers)) fail("the knockout takes 2, 4, 8 or 16 clubs");
	const entryStage = KNOCKOUT_ENTRY_STAGES[qualifiers];
	const rounds = zones === 1 ? (teams - 1) * zoneLegs : zoneSize * zoneLegs + interzoneRounds;
	const knockoutRounds = Math.log2(qualifiers);
	return {
		rounds,
		qualifiers,
		entryStage,
		knockoutRounds,
		maxGames: rounds + knockoutRounds * knockoutLegs
	};
}
var COPA_DO_BRASIL = {
	mode: "copadobrasil",
	label: "Copa do Brasil",
	name: n("Copa do Brasil", "Copa do Brasil", "Copa do Brasil")
};
var FA_CUP = {
	mode: "facup",
	label: "FA Cup",
	name: n("FA Cup", "FA Cup", "FA Cup")
};
var LIBERTADORES = {
	mode: "libertadores",
	league: "libertadores",
	format: "groups",
	seasonTitleType: "libertadores",
	label: "Libertadores",
	name: n("Libertadores", "Copa Libertadores", "Libertadores")
};
var CHAMPIONS = {
	mode: "champions",
	league: "champions",
	format: "leaguePhase",
	label: "Champions",
	name: n("Champions", "Champions League", "Champions")
};
var BRAZILIAN_SEASON_COMPETITIONS = {
	league: {
		label: "Brasileirão",
		name: n("Brasileirão", "Brasileirão", "Brasileirão"),
		aliases: ["Brasileirao"]
	},
	domesticCup: COPA_DO_BRASIL,
	continental: LIBERTADORES
};
var ENGLISH_SEASON_COMPETITIONS = {
	league: {
		label: "Premier League",
		name: n("Premier League", "Premier League", "Premier League")
	},
	domesticCup: FA_CUP,
	continental: CHAMPIONS
};
var repeat = (count, pot) => Array(count).fill(pot);
var LEAGUES = {
	brasileirao: {
		modes: [
			"season",
			"knockout2002",
			"roundRobin",
			"copadobrasil"
		],
		roundRobinTeams: 20,
		winsTiebreak: true,
		dailyGroup: "br",
		midSeasonDraftLeagueRound: 19,
		seasonCompetitions: BRAZILIAN_SEASON_COMPETITIONS,
		season: {
			league: "brasileirao",
			name: n("Temporada Brasileira", "Brazilian Season", "Temporada Brasileña"),
			blurb: n("Calendário brasileiro sem estaduais: Brasileirão, Copa do Brasil, Libertadores e pausa de Copa do Mundo intercalados. Mesmo draft e mesmas configurações dos modos normais.", "A Brazilian calendar with no state leagues: Brasileirão, Copa do Brasil, Libertadores and a World Cup break interleaved. Same draft and same settings as the normal modes.", "Calendario brasileño sin estaduales: Brasileirão, Copa de Brasil, Libertadores y pausa de Mundial intercalados. Mismo draft y mismas configuraciones de los modos normales."),
			fieldSize: 66,
			leagueTeams: 20,
			domesticCupFieldSize: 32,
			domesticCupEntryStage: "phase5",
			domesticCupOpponents: 31,
			continentalOpponents: 7,
			untaggedOpponents: "all",
			domesticCupPotOrder: [...repeat(7, 2), ...repeat(24, 3)],
			continentalPotOrder: [
				1,
				1,
				2,
				2,
				3,
				3,
				3
			],
			domesticCupAfterLeagueRound: [
				[3, 0],
				[6, 1],
				[10, 2],
				[13, 3],
				[20, 4],
				[23, 5],
				[29, 6],
				[32, 7],
				[37, 8]
			],
			continentalAfterLeagueRound: [
				[1, 0],
				[5, 1],
				[9, 2],
				[14, 3],
				[17, 4],
				[19, 5],
				[22, 6],
				[25, 7],
				[28, 8],
				[31, 9],
				[34, 10],
				[36, 11],
				[37, 12]
			],
			worldCupAfterLeagueRound: 18
		}
	},
	brasileirao2026: {
		modes: ["roundRobin"],
		roundRobinTeams: 20,
		leagueName: n("Brasileirão 2026", "Brasileirão 2026", "Brasileirão 2026"),
		leagueBlurb: n("Os 20 clubes do Brasileirão 2026, turno e returno. O 38-0 literal com mando de campo normal.", "The 20 clubs of Brasileirão 2026, home and away. The literal 38-0 with normal home advantage.", "Los 20 clubes del Brasileirão 2026, ida y vuelta. El 38-0 literal con localía normal."),
		winsTiebreak: true,
		dailyGroup: "br",
		starsDraft: false
	},
	english: {
		modes: [
			"season",
			"facup",
			"roundRobin"
		],
		roundRobinTeams: 20,
		leagueName: n("Premier League", "Premier League", "Premier League"),
		leagueBlurb: n("20 clubes, turno e returno. O sonhado 38-0 inglês.", "20 clubs, home and away. The dream 38-0 unbeaten season.", "20 clubes, ida y vuelta. La soñada temporada invicta 38-0."),
		winsTiebreak: false,
		dailyGroup: "en",
		seasonCompetitions: ENGLISH_SEASON_COMPETITIONS,
		season: {
			league: "english",
			name: n("Temporada Inglesa", "English Season", "Temporada Inglesa"),
			blurb: n("Calendário longo: liga inglesa, FA Cup e Champions no modelo moderno: 36 clubes, 8 jogos de fase de liga, playoff e mata-mata. Mesmo draft e mesmas configurações dos modos normais.", "A long calendar: English league, FA Cup and the modern Champions model: 36 clubs, 8 league-phase games, play-off and knockouts. Same draft and same settings as the normal modes.", "Calendario largo: liga inglesa, FA Cup y Champions en el modelo moderno: 36 clubes, 8 partidos de fase de liga, play-off y eliminatorias. Mismo draft y mismas configuraciones de los modos normales."),
			fieldSize: 126,
			leagueTeams: 20,
			domesticCupFieldSize: 64,
			domesticCupEntryStage: "faround3",
			domesticCupOpponents: 63,
			continentalOpponents: 35,
			untaggedOpponents: "split",
			domesticCupPotOrder: [...repeat(15, 0), ...repeat(48, 3)],
			continentalPotOrder: Array.from({ length: 35 }, (_, index) => Math.min(3, Math.floor(index / 35 * 4))),
			domesticCupAfterLeagueRound: [
				[3, 0],
				[8, 1],
				[13, 2],
				[20, 3],
				[26, 4],
				[32, 5]
			],
			continentalAfterLeagueRound: [
				[1, 0],
				[3, 1],
				[5, 2],
				[8, 3],
				[11, 4],
				[14, 5],
				[17, 6],
				[19, 7],
				[21, 8],
				[23, 9],
				[25, 10],
				[27, 11],
				[29, 12],
				[31, 13],
				[33, 14],
				[35, 15],
				[37, 16]
			],
			worldCupAfterLeagueRound: null
		}
	},
	selecoes: {
		modes: ["worldcup"],
		winsTiebreak: false,
		dailyGroup: "wc"
	},
	wc2026: {
		modes: ["worldcup"],
		winsTiebreak: false,
		dailyGroup: "wc",
		starsDraft: false
	},
	euro: {
		modes: ["euro"],
		winsTiebreak: false,
		dailyGroup: "euro"
	},
	libertadores: {
		modes: ["libertadores"],
		winsTiebreak: false,
		dailyGroup: "lib"
	},
	champions: {
		modes: ["champions"],
		winsTiebreak: false,
		dailyGroup: "ch",
		seasonCompetitions: {
			...BRAZILIAN_SEASON_COMPETITIONS,
			continental: CHAMPIONS
		}
	},
	copaamerica: {
		modes: ["copaamerica"],
		winsTiebreak: false,
		dailyGroup: "wc"
	},
	bundesliga: {
		modes: ["roundRobin"],
		roundRobinTeams: 18,
		leagueName: n("Bundesliga", "Bundesliga", "Bundesliga"),
		leagueBlurb: n("18 clubes, turno e returno: 34 rodadas da liga alemã.", "18 clubs, home and away: 34 rounds of the German league.", "18 clubes, ida y vuelta: 34 fechas de la liga alemana."),
		rivalEdge: { stars: 1.5 },
		winsTiebreak: false,
		dailyGroup: "ch"
	},
	seriea: {
		modes: ["roundRobin"],
		roundRobinTeams: 20,
		leagueName: n("Serie A", "Serie A", "Serie A"),
		leagueBlurb: n("20 clubes, turno e returno: 38 rodadas da liga italiana.", "20 clubs, home and away: 38 rounds of the Italian league.", "20 clubes, ida y vuelta: 38 fechas de la liga italiana."),
		rivalEdge: {
			classic: 1,
			stars: 2
		},
		winsTiebreak: false,
		dailyGroup: "ch"
	},
	ligue1: {
		modes: ["roundRobin"],
		roundRobinTeams: 18,
		leagueName: n("Ligue 1", "Ligue 1", "Ligue 1"),
		leagueBlurb: n("18 clubes, turno e returno: 34 rodadas da liga francesa.", "18 clubs, home and away: 34 rounds of the French league.", "18 clubes, ida y vuelta: 34 fechas de la liga francesa."),
		rivalEdge: { stars: 1.75 },
		winsTiebreak: false,
		dailyGroup: "ch"
	},
	clubworldcup: {
		modes: ["clubworldcup"],
		winsTiebreak: false,
		dailyGroup: "wc"
	},
	mls: {
		modes: ["knockout2002"],
		regularPhase: MLS_FORMAT,
		leagueName: n("MLS", "MLS", "MLS"),
		leagueBlurb: n("30 clubes em duas conferências, 34 rodadas e mata-mata em jogo único com os 8 melhores de cada uma. Perfeição = 38-0.", "30 clubs in two conferences, 34 rounds and single-game play-offs for the top 8 of each. Perfection = 38-0.", "30 clubes en dos conferencias, 34 fechas y eliminatorias a partido único con los 8 mejores de cada una. La perfección = 38-0."),
		rivalEdge: {
			classic: 1.25,
			stars: 2.5
		},
		winsTiebreak: true,
		dailyGroup: "lib"
	},
	ligamx: {
		modes: ["knockout2002"],
		regularPhase: LIGA_MX_FORMAT,
		leagueName: n("Liga MX", "Liga MX", "Liga MX"),
		leagueBlurb: n("18 clubes, turno único de 17 rodadas e liguilla em ida e volta com os 8 melhores. Perfeição = 23-0.", "18 clubs, a single round robin of 17 rounds and two-legged play-offs for the top 8. Perfection = 23-0.", "18 clubes, una sola vuelta de 17 fechas y liguilla a ida y vuelta con los 8 mejores. La perfección = 23-0."),
		rivalEdge: {
			classic: .75,
			stars: 1.5
		},
		winsTiebreak: false,
		dailyGroup: "lib"
	},
	argentina: {
		modes: ["knockout2002"],
		regularPhase: ARGENTINA_FORMAT,
		leagueName: n("Campeonato Argentino", "Argentine League", "Campeonato Argentino"),
		leagueBlurb: n("30 clubes em duas zonas, 16 rodadas e mata-mata em jogo único com os 8 melhores de cada uma. Perfeição = 20-0.", "30 clubs in two zones, 16 rounds and single-game play-offs for the top 8 of each. Perfection = 20-0.", "30 clubes en dos zonas, 16 fechas y eliminatorias a partido único con los 8 mejores de cada una. La perfección = 20-0."),
		rivalEdge: { stars: 1.5 },
		winsTiebreak: false,
		dailyGroup: "lib"
	},
	sudamericana: {
		modes: ["sudamericana"],
		rivalEdge: {
			classic: 2,
			stars: 2
		},
		winsTiebreak: false,
		dailyGroup: "lib"
	}
};
var UNKNOWN_LEAGUE = {
	modes: [
		"season",
		"facup",
		"roundRobin"
	],
	winsTiebreak: false,
	dailyGroup: "wc"
};
function leagueProfile(league) {
	return Object.hasOwn(LEAGUES, league) ? LEAGUES[league] : UNKNOWN_LEAGUE;
}
function starsAllowedFor(league) {
	return leagueProfile(league).starsDraft !== false;
}
var DEFAULT_SEASON_LEAGUE = "brasileirao";
function seasonCompetitionsFor(league) {
	return leagueProfile(league).seasonCompetitions ?? LEAGUES[DEFAULT_SEASON_LEAGUE].seasonCompetitions;
}
function seasonCalendarFor(league) {
	return leagueProfile(league).season ?? LEAGUES[DEFAULT_SEASON_LEAGUE].season;
}
function seasonCalendarCompetitionsFor(league) {
	return seasonCompetitionsFor(seasonCalendarFor(league).league);
}
function allSeasonCompetitions() {
	return Object.values(LEAGUES).flatMap((profile) => profile.seasonCompetitions ? [profile.seasonCompetitions] : []);
}
//#endregion
//#region src/engine/daily.ts
var DAILY_MODIFIER_FIRST_DAY_INDEX = dailyDuelDayIndexForDate("2026-08-04");
var GROUP_OPTIONS = {
	br: [
		{
			league: "brasileirao",
			mode: "knockout2002"
		},
		{
			league: "brasileirao",
			mode: "roundRobin"
		},
		{
			league: "brasileirao",
			mode: "copadobrasil"
		}
	],
	en: [{
		league: "english",
		mode: "roundRobin"
	}, {
		league: "english",
		mode: "facup"
	}],
	wc: [{
		league: "selecoes",
		mode: "worldcup"
	}, {
		league: "wc2026",
		mode: "worldcup"
	}],
	lib: [{
		league: "libertadores",
		mode: "libertadores"
	}],
	ch: [{
		league: "champions",
		mode: "champions"
	}],
	euro: [{
		league: "euro",
		mode: "euro"
	}],
	season: [{
		league: "brasileirao",
		mode: "season"
	}, {
		league: "english",
		mode: "season"
	}],
	sbr: [{
		league: "brasileirao",
		mode: "season"
	}],
	sen: [{
		league: "english",
		mode: "season"
	}]
};
var DAILY_DUEL_MODES = {
	brasileirao: [
		"knockout2002",
		"roundRobin",
		"copadobrasil"
	],
	brasileirao2026: ["roundRobin"],
	english: ["roundRobin", "facup"],
	selecoes: ["worldcup"],
	wc2026: ["worldcup"],
	euro: ["euro"],
	copaamerica: ["copaamerica"],
	clubworldcup: ["clubworldcup"],
	sudamericana: ["sudamericana"],
	libertadores: ["libertadores"],
	champions: ["champions"],
	bundesliga: ["roundRobin"],
	seriea: ["roundRobin"],
	ligue1: ["roundRobin"],
	mls: ["knockout2002"],
	ligamx: ["knockout2002"],
	argentina: ["knockout2002"]
};
var DAILY_DUEL_EXTRA_MODES = {
	brasileirao: [
		"knockout2002",
		"roundRobin",
		"copadobrasil",
		"season"
	],
	english: [
		"roundRobin",
		"facup",
		"season"
	]
};
function dailyDuelModesFor(league, dayIndex, extraSlot) {
	if (extraSlot && dayIndex >= DAILY_MODIFIER_FIRST_DAY_INDEX) return DAILY_DUEL_EXTRA_MODES[league] ?? DAILY_DUEL_MODES[league];
	return DAILY_DUEL_MODES[league];
}
var DAILY_DUEL_FORMATION_IDS_V1 = [
	"4-3-3",
	"4-2-3-1",
	"4-2-4"
];
var formationsFor = (ids) => FORMATIONS.filter((formation) => ids.includes(formation.id));
var DAILY_DUEL_FORMATIONS_V1 = formationsFor(DAILY_DUEL_FORMATION_IDS_V1);
var DAILY_LEGACY_FORMATION_IDS = [
	"4-3-3",
	"4-4-2",
	"4-2-3-1",
	"3-5-2",
	"4-2-4"
];
var STYLES = [
	"defensive",
	"balanced",
	"offensive"
];
function groupForLeague(league) {
	return leagueProfile(league).dailyGroup;
}
function groupForDaily(league, mode) {
	if (mode === "season") return "season";
	return groupForLeague(league);
}
var ROLLOVER_MS$1 = 3 * 36e5;
var DAY_MS$1 = 24 * 36e5;
var DUEL_ERA_EARLY_OPEN_MS = Date.UTC(2026, 6, 16, 23, 0, 0);
var DUEL_ERA_FIRST_DAY_OPEN_MS = Date.UTC(2026, 6, 17, 3, 0, 0);
function challengeDayIndex(nowMs) {
	if (nowMs >= DUEL_ERA_EARLY_OPEN_MS && nowMs < DUEL_ERA_FIRST_DAY_OPEN_MS) return Math.floor((DUEL_ERA_FIRST_DAY_OPEN_MS - ROLLOVER_MS$1) / DAY_MS$1);
	return Math.floor((nowMs - ROLLOVER_MS$1) / DAY_MS$1);
}
var DAILY_EPOCH_DAY = challengeDayIndex(Date.UTC(2026, 5, 16, 3, 0, 0));
function challengeNumber(dayIndex) {
	return dayIndex - DAILY_EPOCH_DAY + 1;
}
function challengeDayFromNumber(n) {
	return DAILY_EPOCH_DAY + n - 1;
}
function hashSeed(dayIndex, group, salt = 0) {
	const seedGroup = group === "season" ? "sbr" : group;
	const key = seedGroup.charCodeAt(0) * 131 + (seedGroup.charCodeAt(1) || 0);
	let h = Math.imul(dayIndex >>> 0, 2654435761) + Math.imul(key, 40503) + Math.imul(salt, 2246822507) >>> 0;
	h ^= h >>> 15;
	h = Math.imul(h, 739982445);
	h ^= h >>> 12;
	h = Math.imul(h, 695872825);
	h ^= h >>> 15;
	return h >>> 0;
}
function dailyDrawSeed(draftSeed) {
	let h = (Math.imul(draftSeed >>> 0, 2246822507) ^ 2654435769) >>> 0;
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909);
	h ^= h >>> 16;
	return h >>> 0;
}
function dailyChallengeFor(group, dayIndex) {
	if (dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX) return dailyDuelChallengeFor(dayIndex, dailyDuelPlanForDay(dayIndex), 0, false);
	const seed = hashSeed(dayIndex, group);
	const rng = mulberry32(seed);
	const opts = GROUP_OPTIONS[group];
	const { league, mode } = opts[Math.floor(rng() * opts.length)];
	return {
		group,
		league,
		mode,
		formationId: DAILY_LEGACY_FORMATION_IDS[Math.floor(rng() * DAILY_LEGACY_FORMATION_IDS.length)],
		style: STYLES[Math.floor(rng() * STYLES.length)],
		seed,
		dayIndex,
		number: challengeNumber(dayIndex),
		stars: false,
		encyclopedia: null
	};
}
var DAILY_EXTRA_SEED_SALT = 120;
function dailyDuelChallengeFor(dayIndex, duel, seedSalt, extraSlot) {
	const league = duel.pool;
	const seed = hashSeed(dayIndex, groupForLeague(league), seedSalt);
	const rng = mulberry32(seed);
	const modes = dailyDuelModesFor(league, dayIndex, extraSlot);
	const drawnMode = modes[Math.floor(rng() * modes.length)];
	const mode = duel.scheduled?.mode ?? drawnMode;
	const legacyFormationId = DAILY_DUEL_FORMATIONS_V1[Math.floor(rng() * DAILY_DUEL_FORMATIONS_V1.length)].id;
	const formationId = dayIndex >= DAILY_DUEL_FORMATION_V2_DAY_INDEX ? dailyDuelFormationForDay(dayIndex, league, extraSlot ? "extra" : "main", duel.source === "schedule", curatedDuelPositionsForDay(dayIndex, extraSlot ? "extra" : "main")) : legacyFormationId;
	const style = STYLES[Math.floor(rng() * STYLES.length)];
	let stars = false;
	let encyclopedia = null;
	if (dayIndex >= DAILY_MODIFIER_FIRST_DAY_INDEX) {
		const starsRoll = rng();
		const encyclopediaRoll = rng();
		stars = starsAllowedFor(league) && starsRoll < .5;
		encyclopedia = encyclopediaRoll < .5;
	}
	return {
		group: groupForDaily(league, mode),
		league,
		mode,
		formationId,
		style,
		seed,
		dayIndex,
		number: challengeNumber(dayIndex),
		stars,
		encyclopedia,
		duel
	};
}
function dailyExtraChallengeFor(dayIndex) {
	if (dayIndex < DAILY_DUEL_EXTRA_FIRST_DAY_INDEX) return null;
	return dailyDuelChallengeFor(dayIndex, dailyExtraDuelPlanForDay(dayIndex), DAILY_EXTRA_SEED_SALT, true);
}
//#endregion
//#region src/engine/schedule.ts
function singleRoundRobin(n) {
	if (!Number.isInteger(n) || n < 2 || n % 2 !== 0) throw new Error(`singleRoundRobin requires an even team count of at least 2 (received ${n})`);
	const teams = Array.from({ length: n }, (_, i) => i);
	const rounds = [];
	const fixed = teams[0];
	let rest = teams.slice(1);
	for (let r = 0; r < n - 1; r++) {
		const round = [];
		const line = [fixed, ...rest];
		for (let i = 0; i < n / 2; i++) {
			const a = line[i];
			const b = line[n - 1 - i];
			round.push(r % 2 === 0 ? {
				home: a,
				away: b
			} : {
				home: b,
				away: a
			});
		}
		rounds.push(round);
		rest = [rest[rest.length - 1], ...rest.slice(0, rest.length - 1)];
	}
	return rounds;
}
function doubleRoundRobin(n) {
	const first = singleRoundRobin(n);
	const second = first.map((round) => round.map((f) => ({
		home: f.away,
		away: f.home
	})));
	return [...first, ...second];
}
function twoZoneRoundRobin(zoneA, zoneB, zoneLegs, interzoneRounds) {
	const m = zoneA.length;
	if (zoneB.length !== m || m < 3 || m % 2 !== 1) throw new Error(`twoZoneRoundRobin requires two zones of the same odd size of at least 3 (received ${zoneA.length} and ${zoneB.length})`);
	if (new Set([...zoneA, ...zoneB]).size !== 2 * m) throw new Error("twoZoneRoundRobin requires every club in exactly one zone");
	if (!Number.isInteger(interzoneRounds) || interzoneRounds < 0 || zoneLegs + interzoneRounds > m) throw new Error(`twoZoneRoundRobin cannot schedule ${zoneLegs} rest games and ${interzoneRounds} interzone rounds without repeating a pairing in zones of ${m}`);
	const zoneRounds = Array.from({ length: m }, () => []);
	for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) zoneRounds[(i + j) % m].push((j - i) % 2 === 1 ? [i, j] : [j, i]);
	const restOf = (round) => round * (m + 1) / 2 % m;
	const roundOfRest = Array.from({ length: m }, () => 0);
	for (let round = 0; round < m; round++) roundOfRest[restOf(round)] = round;
	const interzone = (aLocal, shift) => {
		const a = zoneA[aLocal];
		const b = zoneB[(aLocal + shift) % m];
		return shift % 2 === 0 ? {
			home: b,
			away: a
		} : {
			home: a,
			away: b
		};
	};
	const rounds = [];
	for (let pass = 0; pass < zoneLegs; pass++) {
		const game = (zone) => ([home, away]) => pass === 0 ? {
			home: zone[home],
			away: zone[away]
		} : {
			home: zone[away],
			away: zone[home]
		};
		for (let round = 0; round < m; round++) {
			const rest = restOf(round);
			const roundB = roundOfRest[(rest + pass) % m];
			rounds.push([
				...zoneRounds[round].map(game(zoneA)),
				...zoneRounds[roundB].map(game(zoneB)),
				interzone(rest, pass)
			]);
		}
	}
	for (let extra = 0; extra < interzoneRounds; extra++) rounds.push(Array.from({ length: m }, (_, aLocal) => interzone(aLocal, zoneLegs + extra)));
	return rounds;
}
function libertadoresGroupFixtures() {
	const first = [
		[{
			home: 0,
			away: 1
		}, {
			home: 3,
			away: 2
		}],
		[{
			home: 2,
			away: 0
		}, {
			home: 1,
			away: 3
		}],
		[{
			home: 0,
			away: 3
		}, {
			home: 2,
			away: 1
		}]
	];
	const second = [...first].reverse().map((round) => round.map((f) => ({
		home: f.away,
		away: f.home
	})));
	return [...first, ...second];
}
//#endregion
//#region src/engine/penalties.ts
var PENALTIES_PER_TEAM_MATCH = .15;
var PENALTY_CONVERSION_RATE = .76;
var PENALTY_OPEN_PLAY_XG_DEBIT = PENALTIES_PER_TEAM_MATCH * .75;
var openPlayXgAfterPenaltyDebit = (xg) => Math.max(0, xg - PENALTY_OPEN_PLAY_XG_DEBIT);
var takerWeight = (player) => Math.pow(player.overall / 80, 3);
function drawWeightedPenaltyTaker(players, rng) {
	if (players.length === 0) return void 0;
	const weights = players.map(takerWeight);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	let draw = rng() * total;
	let index = 0;
	while (index < players.length - 1 && (draw -= weights[index]) > 0) index++;
	return players[index];
}
function weightedPenaltyOrder(xi, rng) {
	const order = [];
	const outfield = xi.filter((player) => player.pos !== "GOL");
	while (outfield.length > 1) {
		const taker = drawWeightedPenaltyTaker(outfield, rng);
		order.push(taker);
		outfield.splice(outfield.indexOf(taker), 1);
	}
	order.push(...outfield);
	return [...order, ...xi.filter((player) => player.pos === "GOL")];
}
var takerFor = (xi, rng) => {
	const outfield = xi.filter((player) => player.pos !== "GOL");
	return drawWeightedPenaltyTaker(outfield.length ? outfield : xi, rng);
};
var keeperFor = (xi) => xi.find((p) => p.pos === "GOL");
function penaltyTexts(side, taker, scored) {
	const keeper = keeperFor(side.opponentXI);
	if (side.team === "user") return {
		call: L(`PÊNALTI! ${taker.name} ajeita a bola...`, `PENALTY! ${taker.name} places the ball...`, `¡PENAL! ${taker.name} acomoda la pelota...`),
		result: scored ? L(`${taker.name} bate... GOOOOOL!`, `${taker.name} steps up... GOOOAL!`, `${taker.name} le pega... ¡GOOOOL!`) : L(`${taker.name} bate... PERDEEEU!`, `${taker.name} steps up... MISSES!`, `${taker.name} le pega... ¡FALLÓ!`),
		resultIcon: scored ? "⚽" : "🧤"
	};
	return {
		call: L(`PÊNALTI CONTRA! ${taker.name} vai pra bola...`, `PENALTY AGAINST! ${taker.name} steps up...`, `¡PENAL EN CONTRA! ${taker.name} va al balón...`),
		result: scored ? L(`${taker.name} bate... gol deles.`, `${taker.name} strikes... they score.`, `${taker.name} remata... gol de ellos.`) : keeper ? L(`${taker.name} bate... ${keeper.name} DEFENDE!`, `${taker.name} strikes... ${keeper.name} SAVES!`, `${taker.name} remata... ¡${keeper.name} ATAJA!`) : L(`${taker.name} bate... PRA FORA!`, `${taker.name} strikes... WIDE!`, `${taker.name} remata... ¡AFUERA!`),
		resultIcon: scored ? "⚽" : "🧤"
	};
}
function simulatePenaltyIncidents(sides, fromMin, toMin, rng) {
	const dur = Math.max(0, toMin - fromMin);
	const frac = dur / 90;
	const goals = [];
	const incidents = [];
	if (dur <= 0) return {
		goals,
		incidents
	};
	const latestCallMinute = Math.max(fromMin + 1, toMin - 1);
	const minute = () => fromMin + 1 + Math.floor(rng() * Math.max(1, latestCallMinute - fromMin));
	for (const side of sides) {
		if (rng() >= .15 * frac) continue;
		const taker = takerFor(side.xi, rng);
		if (!taker) continue;
		const callMinute = minute();
		const resultMinute = Math.min(toMin, callMinute + 1);
		const scored = rng() < PENALTY_CONVERSION_RATE;
		const text = penaltyTexts(side, taker, scored);
		incidents.push({
			minute: callMinute,
			icon: "⚪",
			text: text.call,
			team: side.team,
			penalty: "call",
			taker: taker.name
		});
		incidents.push({
			minute: resultMinute,
			icon: text.resultIcon,
			text: text.result,
			team: side.team,
			penalty: scored ? "scored" : "missed",
			taker: taker.name
		});
		if (scored) goals.push({
			minute: resultMinute,
			team: side.team,
			scorer: taker.name,
			penalty: true
		});
	}
	return {
		goals: goals.sort((a, b) => a.minute - b.minute),
		incidents: incidents.sort((a, b) => a.minute - b.minute)
	};
}
//#endregion
//#region src/engine/sim.ts
var MODE_CONFIG = {
	knockout2002: {
		teams: 26,
		label: "Mata-Mata",
		maxGames: 31
	},
	roundRobin: {
		teams: 20,
		label: "Pontos Corridos",
		maxGames: 38
	},
	copadobrasil: {
		teams: 64,
		label: "Copa do Brasil",
		maxGames: 13
	},
	facup: {
		teams: 112,
		label: "FA Cup",
		maxGames: 8
	},
	worldcup: {
		teams: 48,
		label: "Copa do Mundo",
		maxGames: 8
	},
	copaamerica: {
		teams: 16,
		label: "Copa América",
		maxGames: 6
	},
	clubworldcup: {
		teams: 32,
		label: "Copa do Mundo de Clubes",
		maxGames: 7
	},
	euro: {
		teams: 24,
		label: "Eurocopa",
		maxGames: 7
	},
	libertadores: {
		teams: 32,
		label: "Libertadores",
		maxGames: 13
	},
	sudamericana: {
		teams: 32,
		label: "Copa Sul-Americana",
		maxGames: 15
	},
	champions: {
		teams: 36,
		label: "Champions League",
		maxGames: 17
	},
	season: {
		teams: 80,
		label: "Temporada",
		maxGames: 69
	}
};
function isCupMode(mode) {
	return mode === "copadobrasil" || mode === "facup" || mode === "season";
}
function teamsFor(league, mode) {
	if (mode === "roundRobin") return leagueProfile(league).roundRobinTeams ?? MODE_CONFIG.roundRobin.teams;
	if (mode === "season") return seasonCalendarFor(league).fieldSize;
	if (mode === "knockout2002") return leagueProfile(league).regularPhase?.teams ?? MODE_CONFIG.knockout2002.teams;
	return MODE_CONFIG[mode].teams;
}
var STYLE_MODS = {
	defensive: {
		own: .86,
		opp: .78
	},
	balanced: {
		own: 1,
		opp: 1
	},
	offensive: {
		own: 1.16,
		opp: 1.12
	}
};
function formationMods(f) {
	const count = {
		def: 0,
		mid: 0,
		atk: 0
	};
	for (const s of f.slots) if (s.pos !== "GOL") count[SECTOR[s.pos]]++;
	return {
		own: 1 + .055 * (count.atk - 3) + .02 * (count.mid - 3),
		opp: 1 - .045 * (count.def - 3 - 1) - .03 * (count.mid - 3)
	};
}
function combineMods(a, b) {
	return {
		own: a.own * b.own,
		opp: a.opp * b.opp
	};
}
var BOUNDS = {
	ai: {
		min: .45,
		max: 2.3,
		hard: 2.7
	},
	user: {
		min: .3,
		max: 2.6,
		hard: 3
	}
};
var boundsFor = (a, b) => a.isUser || b.isUser ? BOUNDS.user : BOUNDS.ai;
var GAP_STRETCH = {
	start: 8,
	full: 24,
	maxBonus: .5,
	minCut: .35,
	hardBonus: .4
};
function gapStretch(a, b) {
	if (a.isUser === b.isUser) return 0;
	if ((a.cupEdge ?? 0) > 0 || (b.cupEdge ?? 0) > 0) return 0;
	const user = a.isUser ? a : b;
	const ai = a.isUser ? b : a;
	const gap = user.ratings.overall - ai.ratings.overall;
	if (gap <= 0) return 0;
	return Math.min(1, Math.max(0, (gap - GAP_STRETCH.start) / (GAP_STRETCH.full - GAP_STRETCH.start)));
}
function hardCaps(homeT, awayT) {
	const { hard } = boundsFor(homeT, awayT);
	const stretch = GAP_STRETCH.hardBonus * gapStretch(homeT, awayT);
	return {
		home: hard + (homeT.isUser ? stretch : 0),
		away: hard + (awayT.isUser ? stretch : 0)
	};
}
function edgeVs(user) {
	return Math.min(3.5, Math.max(1, 1.2 + .18 * (user.ratings.overall - 84))) + (user.rivalEdge ?? 0);
}
var POSITION_CATALOG_RIVAL_EDGE = {
	bundesliga: {
		classic: .25,
		stars: 1.75
	},
	seriea: { stars: 1.25 },
	ligue1: { classic: .4 },
	mls: {
		classic: 1.75,
		stars: 2.1
	},
	ligamx: {
		classic: .5,
		stars: 1.25
	}
};
var BUNDESLIGA_HISTORY_RIVAL_EDGE = { stars: 1.25 };
var SUDAMERICANA_EXPANSION_RIVAL_EDGE = {
	classic: 1.5,
	stars: 1.25
};
function rivalEdgeFor(league, stars, catalogRevision, engineVersion) {
	const kind = stars ? "stars" : "classic";
	if (league === "bundesliga" && usesBundesligaHistoryCatalog(catalogRevision, engineVersion)) return BUNDESLIGA_HISTORY_RIVAL_EDGE[kind];
	if (league === "sudamericana" && usesSudamericanaExpansionCatalog(catalogRevision, engineVersion)) return SUDAMERICANA_EXPANSION_RIVAL_EDGE[kind];
	return (usesPositionCatalog(catalogRevision, engineVersion) ? POSITION_CATALOG_RIVAL_EDGE[league]?.[kind] : void 0) ?? leagueProfile(league).rivalEdge?.[kind];
}
function formMult(team) {
	return 1 + .04 * Math.max(-3.3, Math.min(3.3, team.form));
}
var HOME_BASE_XG = 1.5;
var AWAY_BASE_XG = 1.08;
var NEUTRAL_BASE_XG = HOME_BASE_XG;
function lambda(team, opp, home, neutral = false) {
	let effAtk = .72 * team.ratings.atk + .28 * team.ratings.mid;
	let effDef = .78 * opp.ratings.def + .22 * opp.ratings.mid;
	const cup = (team.cupEdge ?? opp.cupEdge ?? 0) > 0;
	if (!team.isUser && opp.isUser) effAtk += cup ? 0 : edgeVs(opp);
	if (team.isUser && !opp.isUser) effDef += cup ? 0 : edgeVs(team);
	if (team.isUser && team.cupEdge) effAtk += team.cupEdge * .2;
	if (opp.isUser && opp.cupEdge) effDef += opp.cupEdge;
	const factor = Math.pow(10, (effAtk - effDef) / 12);
	const base = (neutral ? NEUTRAL_BASE_XG : home ? HOME_BASE_XG : AWAY_BASE_XG) * factor;
	let { min, max } = boundsFor(team, opp);
	const stretch = gapStretch(team, opp);
	if (team.isUser) max += GAP_STRETCH.maxBonus * stretch;
	else min = Math.max(.12, min * (1 - GAP_STRETCH.minCut * stretch));
	return Math.min(max, Math.max(min, base * team.mods.own * opp.mods.opp * formMult(team)));
}
function matchLambdas(homeT, awayT, neutral = false) {
	return {
		home: lambda(homeT, awayT, true, neutral),
		away: lambda(awayT, homeT, false, neutral)
	};
}
function simExtraTime(homeT, awayT, rng, neutral = false) {
	const lam = matchLambdas(homeT, awayT, neutral);
	const frac = 1 / 3;
	const formH = Math.exp((rng() - .5) * .5);
	const formA = Math.exp((rng() - .5) * .5);
	return {
		homeGoals: poisson(lam.home * frac * formH, rng),
		awayGoals: poisson(lam.away * frac * formA, rng)
	};
}
function easeOff(goals, rng) {
	if (goals <= 6) return goals;
	let g = 6;
	for (let i = 6; i < goals; i++) if (rng() < .75) g++;
	return g;
}
function simMatch(homeT, awayT, rng, debitPenaltyXg = false, neutral = false) {
	const formH = Math.exp((rng() - .5) * .5);
	const formA = Math.exp((rng() - .5) * .5);
	const caps = hardCaps(homeT, awayT);
	const homeXg = Math.min(caps.home, lambda(homeT, awayT, true, neutral) * formH);
	const awayXg = Math.min(caps.away, lambda(awayT, homeT, false, neutral) * formA);
	return {
		homeGoals: easeOff(poisson(debitPenaltyXg ? openPlayXgAfterPenaltyDebit(homeXg) : homeXg, rng), rng),
		awayGoals: easeOff(poisson(debitPenaltyXg ? openPlayXgAfterPenaltyDebit(awayXg) : awayXg, rng), rng)
	};
}
var SCORER_WEIGHT = {
	CA: 4,
	PE: 2.8,
	PD: 2.8,
	MEI: 2,
	VOL: .7,
	ZAG: .45,
	LD: .6,
	LE: .6,
	GOL: 0
};
function pickScorers(xi, goals, rng) {
	const weights = xi.map((p) => SCORER_WEIGHT[p.pos] * Math.pow(p.overall / 80, 3));
	const total = weights.reduce((a, b) => a + b, 0);
	const scorers = [];
	for (let g = 0; g < goals; g++) {
		let r = rng() * total;
		for (let i = 0; i < xi.length; i++) {
			r -= weights[i];
			if (r <= 0) {
				scorers.push(xi[i].name);
				break;
			}
		}
	}
	return scorers;
}
var ASSIST_WEIGHT = {
	MEI: 3,
	PE: 2.4,
	PD: 2.4,
	CA: 1.6,
	LD: 1.4,
	LE: 1.4,
	VOL: 1.1,
	ZAG: .3,
	GOL: 0
};
function pickAssist(xi, scorer, rng) {
	if (rng() > .72) return null;
	const cands = xi.filter((p) => p.name !== scorer);
	const weights = cands.map((p) => ASSIST_WEIGHT[p.pos] * Math.pow(p.overall / 80, 2));
	const total = weights.reduce((a, b) => a + b, 0);
	if (total <= 0) return null;
	let r = rng() * total;
	for (let i = 0; i < cands.length; i++) {
		r -= weights[i];
		if (r <= 0) return cands[i].name;
	}
	return null;
}
function leagueUsesWinsTiebreak(league, engineVersion) {
	return engineVersion >= BR_WINS_TIEBREAK_FROM_ENGINE_VERSION && leagueProfile(league).winsTiebreak;
}
function emptyTable(n, league, engineVersion = 8) {
	const tieBreak = league && leagueUsesWinsTiebreak(league, engineVersion) ? "br-wins-v1" : void 0;
	return Array.from({ length: n }, (_, i) => ({
		team: i,
		pts: 0,
		w: 0,
		d: 0,
		l: 0,
		gf: 0,
		ga: 0,
		...tieBreak ? { tieBreak } : {}
	}));
}
function applyResult(table, home, away, s) {
	const h = table[home];
	const a = table[away];
	h.gf += s.homeGoals;
	h.ga += s.awayGoals;
	a.gf += s.awayGoals;
	a.ga += s.homeGoals;
	if (s.homeGoals > s.awayGoals) {
		h.w++;
		h.pts += 3;
		a.l++;
	} else if (s.homeGoals < s.awayGoals) {
		a.w++;
		a.pts += 3;
		h.l++;
	} else {
		h.d++;
		a.d++;
		h.pts++;
		a.pts++;
	}
}
function sortTable(table, league, engineVersion) {
	const winsFirst = table.some((row) => row.tieBreak === "br-wins-v1") || league !== void 0 && engineVersion !== void 0 && leagueUsesWinsTiebreak(league, engineVersion);
	return [...table].sort((x, y) => y.pts - x.pts || (winsFirst ? y.w - x.w : 0) || y.gf - y.ga - (x.gf - x.ga) || y.gf - x.gf || x.team - y.team);
}
var OWN_GOAL_POS_WEIGHT = {
	ZAG: 5,
	LD: 4,
	LE: 4,
	VOL: 3,
	GOL: 2
};
function weightedOwnGoalScorer(xi, rng) {
	const weighted = xi.flatMap((player) => {
		const weight = OWN_GOAL_POS_WEIGHT[player.pos] ?? 1;
		return Array.from({ length: weight }, () => player);
	});
	if (weighted.length === 0) return void 0;
	return weighted[Math.floor(rng() * weighted.length)];
}
function freeMinute(candidate, from, to, blocked) {
	if (!blocked?.has(candidate)) return candidate;
	for (let offset = 1; offset <= to - from; offset++) {
		const later = candidate + offset;
		if (later <= to && !blocked.has(later)) return later;
		const earlier = candidate - offset;
		if (earlier >= from && !blocked.has(earlier)) return earlier;
	}
	return candidate;
}
function simulateOwnGoalEvents(sides, fromMin, toMin, rng, blockedMinutes) {
	const dur = Math.max(0, toMin - fromMin);
	if (dur <= 0) return [];
	const frac = dur / 90;
	const span = Math.max(1, toMin - fromMin + 1);
	const events = [];
	for (const side of sides) {
		if (rng() >= .025 * frac) continue;
		const scorer = weightedOwnGoalScorer(side.xi, rng);
		if (!scorer) continue;
		const minute = freeMinute(fromMin + Math.floor(rng() * span), fromMin, toMin, blockedMinutes);
		events.push({
			minute,
			team: side.team === "user" ? "opp" : "user",
			scorer: scorer.name,
			ownGoal: true
		});
	}
	return events.sort((a, b) => a.minute - b.minute);
}
//#endregion
//#region src/euro.ts
var EURO_GROUP_IDS = [
	"A",
	"B",
	"C",
	"D",
	"E",
	"F"
];
var EURO_THIRD_PLACE_COMBINATION_TABLE = {
	ABCD: [
		{
			winnerGroup: "B",
			thirdGroup: "A"
		},
		{
			winnerGroup: "C",
			thirdGroup: "D"
		},
		{
			winnerGroup: "E",
			thirdGroup: "B"
		},
		{
			winnerGroup: "F",
			thirdGroup: "C"
		}
	],
	ABCE: [
		{
			winnerGroup: "B",
			thirdGroup: "A"
		},
		{
			winnerGroup: "C",
			thirdGroup: "E"
		},
		{
			winnerGroup: "E",
			thirdGroup: "B"
		},
		{
			winnerGroup: "F",
			thirdGroup: "C"
		}
	],
	ABCF: [
		{
			winnerGroup: "B",
			thirdGroup: "A"
		},
		{
			winnerGroup: "C",
			thirdGroup: "F"
		},
		{
			winnerGroup: "E",
			thirdGroup: "B"
		},
		{
			winnerGroup: "F",
			thirdGroup: "C"
		}
	],
	ABDE: [
		{
			winnerGroup: "B",
			thirdGroup: "D"
		},
		{
			winnerGroup: "C",
			thirdGroup: "E"
		},
		{
			winnerGroup: "E",
			thirdGroup: "A"
		},
		{
			winnerGroup: "F",
			thirdGroup: "B"
		}
	],
	ABDF: [
		{
			winnerGroup: "B",
			thirdGroup: "D"
		},
		{
			winnerGroup: "C",
			thirdGroup: "F"
		},
		{
			winnerGroup: "E",
			thirdGroup: "A"
		},
		{
			winnerGroup: "F",
			thirdGroup: "B"
		}
	],
	ABEF: [
		{
			winnerGroup: "B",
			thirdGroup: "E"
		},
		{
			winnerGroup: "C",
			thirdGroup: "F"
		},
		{
			winnerGroup: "E",
			thirdGroup: "B"
		},
		{
			winnerGroup: "F",
			thirdGroup: "A"
		}
	],
	ACDE: [
		{
			winnerGroup: "B",
			thirdGroup: "E"
		},
		{
			winnerGroup: "C",
			thirdGroup: "D"
		},
		{
			winnerGroup: "E",
			thirdGroup: "C"
		},
		{
			winnerGroup: "F",
			thirdGroup: "A"
		}
	],
	ACDF: [
		{
			winnerGroup: "B",
			thirdGroup: "F"
		},
		{
			winnerGroup: "C",
			thirdGroup: "D"
		},
		{
			winnerGroup: "E",
			thirdGroup: "C"
		},
		{
			winnerGroup: "F",
			thirdGroup: "A"
		}
	],
	ACEF: [
		{
			winnerGroup: "B",
			thirdGroup: "E"
		},
		{
			winnerGroup: "C",
			thirdGroup: "F"
		},
		{
			winnerGroup: "E",
			thirdGroup: "C"
		},
		{
			winnerGroup: "F",
			thirdGroup: "A"
		}
	],
	ADEF: [
		{
			winnerGroup: "B",
			thirdGroup: "E"
		},
		{
			winnerGroup: "C",
			thirdGroup: "F"
		},
		{
			winnerGroup: "E",
			thirdGroup: "D"
		},
		{
			winnerGroup: "F",
			thirdGroup: "A"
		}
	],
	BCDE: [
		{
			winnerGroup: "B",
			thirdGroup: "E"
		},
		{
			winnerGroup: "C",
			thirdGroup: "D"
		},
		{
			winnerGroup: "E",
			thirdGroup: "B"
		},
		{
			winnerGroup: "F",
			thirdGroup: "C"
		}
	],
	BCDF: [
		{
			winnerGroup: "B",
			thirdGroup: "F"
		},
		{
			winnerGroup: "C",
			thirdGroup: "D"
		},
		{
			winnerGroup: "E",
			thirdGroup: "C"
		},
		{
			winnerGroup: "F",
			thirdGroup: "B"
		}
	],
	BCEF: [
		{
			winnerGroup: "B",
			thirdGroup: "F"
		},
		{
			winnerGroup: "C",
			thirdGroup: "E"
		},
		{
			winnerGroup: "E",
			thirdGroup: "C"
		},
		{
			winnerGroup: "F",
			thirdGroup: "B"
		}
	],
	BDEF: [
		{
			winnerGroup: "B",
			thirdGroup: "F"
		},
		{
			winnerGroup: "C",
			thirdGroup: "E"
		},
		{
			winnerGroup: "E",
			thirdGroup: "D"
		},
		{
			winnerGroup: "F",
			thirdGroup: "B"
		}
	],
	CDEF: [
		{
			winnerGroup: "B",
			thirdGroup: "F"
		},
		{
			winnerGroup: "C",
			thirdGroup: "E"
		},
		{
			winnerGroup: "E",
			thirdGroup: "D"
		},
		{
			winnerGroup: "F",
			thirdGroup: "C"
		}
	]
};
function compareEuroThirdPlaceRows(a, b) {
	return b.pts - a.pts || b.gf - b.ga - (a.gf - a.ga) || b.gf - a.gf || b.w - a.w || a.stableOrder - b.stableOrder;
}
function euroRoundOf16Pairings(rankedGroups, qualifyingThirdGroups) {
	const key = [...qualifyingThirdGroups].sort().join("");
	const assignment = EURO_THIRD_PLACE_COMBINATION_TABLE[key];
	if (!assignment || qualifyingThirdGroups.length !== 4 || new Set(qualifyingThirdGroups).size !== 4) throw new Error(`Euro round of 16 requires four unique qualifying third-place groups (received ${key || "none"})`);
	const thirdByWinner = new Map(assignment.map(({ winnerGroup, thirdGroup }) => [winnerGroup, rankedGroups[thirdGroup].third]));
	const third = (winnerGroup) => {
		const team = thirdByWinner.get(winnerGroup);
		if (team === void 0) throw new Error(`Euro third-place assignment missing for winner ${winnerGroup}`);
		return team;
	};
	return [
		[rankedGroups.B.winner, third("B")],
		[rankedGroups.A.winner, rankedGroups.C.runnerUp],
		[rankedGroups.F.winner, third("F")],
		[rankedGroups.D.runnerUp, rankedGroups.E.runnerUp],
		[rankedGroups.E.winner, third("E")],
		[rankedGroups.D.winner, rankedGroups.F.runnerUp],
		[rankedGroups.C.winner, third("C")],
		[rankedGroups.A.runnerUp, rankedGroups.B.runnerUp]
	];
}
//#endregion
//#region src/engine/season.ts
function userMatchOutcome(m) {
	if (m.pens) return m.pens.won ? "win" : "loss";
	const gf = m.home ? m.score.homeGoals : m.score.awayGoals;
	const ga = m.home ? m.score.awayGoals : m.score.homeGoals;
	return gf > ga ? "win" : gf === ga ? "draw" : "loss";
}
var SEASON_LABELS = (() => {
	const competitions = allSeasonCompetitions();
	const labels = (key) => [...new Set(competitions.map((item) => item[key].label))];
	const spellings = (key) => [...new Set(competitions.flatMap((item) => [item[key].label, ...item[key].aliases ?? []].map((text) => text.toLowerCase())))];
	return {
		domesticCup: labels("domesticCup"),
		continental: labels("continental"),
		display: {
			domesticCup: spellings("domesticCup"),
			continental: spellings("continental"),
			league: spellings("league")
		}
	};
})();
function seasonFixtureCompetition(label, _league) {
	if (label.includes("Copa do Mundo")) return "worldCup";
	if (SEASON_LABELS.domesticCup.some((name) => label.includes(name))) return "domesticCup";
	if (SEASON_LABELS.continental.some((name) => label.includes(name))) return "continental";
	return "league";
}
var localized = (names) => L(names.pt, names.en, names.es);
function seasonCompetitionName(league, key) {
	if (key === "worldCup") return L("Copa do Mundo", "World Cup", "Copa del Mundo");
	return localized(seasonCompetitionsFor(league)[key].name);
}
function displayRoundPart(part) {
	const compact = part.trim();
	const ordinal = compact.match(/^(\d+)ª rodada$/i);
	if (ordinal) return L(`${ordinal[1]}ª rodada`, `Matchday ${ordinal[1]}`, `Jornada ${ordinal[1]}`);
	const round = compact.match(/^rodada\s+(\d+)$/i);
	if (round) return L(`Rodada ${round[1]}`, `Round ${round[1]}`, `Jornada ${round[1]}`);
	return compact;
}
function displayStagePart(part) {
	const compact = part.trim();
	const leg = compact.match(/^(.*?)\s+—\s+(ida|volta|1st leg|2nd leg|vuelta)$/i);
	if (leg) return `${displayStagePart(leg[1])} — ${/ida|1st/i.test(leg[2]) ? L("ida", "1st leg", "ida") : L("volta", "2nd leg", "vuelta")}`;
	const lower = compact.toLowerCase();
	if (lower === "grupos") return L("grupos", "group stage", "grupos");
	if (lower === "fase de liga") return L("fase de liga", "league phase", "fase de liga");
	if (lower === "final") return L("FINAL", "FINAL", "FINAL");
	if (lower === "play-off") return L("play-off", "play-off", "play-off");
	if (lower === "16 avos") return L("16 avos", "Round of 32", "16avos");
	if (lower === "oitavas") return L("oitavas", "Round of 16", "octavos");
	if (lower === "quartas") return L("quartas", "quarterfinals", "cuartos");
	if (lower === "semifinal") return L("semifinal", "semifinal", "semifinal");
	const phase = lower.match(/^(\d+)ª fase$/);
	if (phase) return L(`${phase[1]}ª fase`, `Round ${phase[1]}`, `Fase ${phase[1]}`);
	return displayRoundPart(compact);
}
var TWO_LEGGED = [
	"phase5",
	"championsplayoff",
	"playoff",
	"round16",
	"quarterfinals",
	"semifinals",
	"final"
];
var isTwoLegged = (stage) => TWO_LEGGED.includes(stage);
function singleLegStage(stage, mode, format) {
	if (mode === "facup" || mode === "worldcup" || mode === "euro" || mode === "copaamerica" || mode === "clubworldcup") return true;
	if (mode === "champions") return stage === "final";
	if (seedHostsSingleLeg(mode, format)) return true;
	if (!isTwoLegged(stage)) return true;
	return stage === "final" && (mode === "copadobrasil" || mode === "libertadores" || mode === "sudamericana");
}
function seedHostsSingleLeg(mode, format) {
	return mode === "knockout2002" && format?.knockoutLegs === 1;
}
function singleLegGoals(tie, seedHosts) {
	if (!tie.g1) return void 0;
	return seedHosts ? {
		a: tie.g1.homeGoals,
		b: tie.g1.awayGoals
	} : {
		a: tie.g1.awayGoals,
		b: tie.g1.homeGoals
	};
}
var NEUTRAL_CLUB_FINAL_MODES = new Set([
	"champions",
	"facup",
	"copadobrasil",
	"libertadores",
	"sudamericana"
]);
function neutralVenueForCompetition(mode, league) {
	return mode === "worldcup" && (league === "selecoes" || league === "wc2026") || mode === "euro" && league === "euro" || mode === "copaamerica" || mode === "clubworldcup";
}
function neutralVenueForClubFinal(mode, stage) {
	return mode === "facup" && stage === "semifinals" || stage === "final" && NEUTRAL_CLUB_FINAL_MODES.has(mode);
}
function finalStageLabel(label) {
	const compact = label.toLowerCase();
	return !/semi[-\s]?final/.test(compact) && /(^|[·\s])final($|[\s—])/.test(compact);
}
function semifinalStageLabel(label) {
	return /semi[-\s]?final/.test(label.toLowerCase());
}
function neutralVenueForMatchLabel(mode, league, label) {
	if (neutralVenueForCompetition(mode, league)) return true;
	const key = seasonFixtureCompetition(label, league);
	if (key === "worldCup") return true;
	if (semifinalStageLabel(label)) return mode === "facup" || key === "domesticCup" && neutralVenueForClubFinal(seasonCompetitionsFor(league).domesticCup.mode, "semifinals");
	if (!finalStageLabel(label)) return false;
	if (key === "domesticCup" || key === "continental") return true;
	return neutralVenueForClubFinal(mode, "final");
}
function neutralVenueForSeasonFixture(s, f) {
	return neutralVenueForMatchLabel(s.mode, s.league, f.label);
}
function neutralVenueForPlayoffStage(s, stage) {
	return neutralVenueForCompetition(s.mode, s.league) || neutralVenueForClubFinal(s.mode, stage);
}
var seasonCounter = 0;
function createSeason(mode, league, user, userXI, opponents, rng, options) {
	const teams = [user, ...opponents.map((o) => o.team)];
	for (const t of teams) t.form = 0;
	const n = teams.length;
	const regularPhase = mode === "knockout2002" ? options?.regularPhase ?? leagueProfile(league).regularPhase : void 0;
	const schedule = regularPhase ? regularPhaseSchedule(regularPhase, teams, rng) : void 0;
	const zones = schedule?.zones;
	const fixtures = isCupMode(mode) || mode === "worldcup" || mode === "euro" || mode === "copaamerica" || mode === "clubworldcup" || mode === "libertadores" || mode === "sudamericana" || mode === "champions" ? [] : mode === "roundRobin" ? doubleRoundRobin(n) : schedule ? schedule.fixtures : singleRoundRobin(n);
	const scheduledFixtures = mode === "roundRobin" || schedule ? fixtures : shuffle(fixtures, rng).map((round) => shuffle(round, rng));
	const s = {
		id: ++seasonCounter,
		mode,
		league,
		teams,
		xiByTeam: [userXI, ...opponents.map((o) => o.xi)],
		playerForm: {},
		userIndex: 0,
		fixtures: scheduledFixtures,
		round: 0,
		table: emptyTable(n, league),
		history: [],
		phase: "league",
		goals: {},
		assists: {}
	};
	if (regularPhase) s.regularPhase = regularPhase;
	if (zones) s.zones = zones;
	if (mode === "copadobrasil") startCup(s);
	else if (mode === "facup") startFACup(s);
	else if (mode === "worldcup" || mode === "euro" || mode === "copaamerica" || mode === "clubworldcup" || mode === "libertadores" || mode === "sudamericana") startSeededGroupStage(s, rng);
	else if (mode === "champions") startChampionsMode(s);
	else if (mode === "season") startSeasonMode(s, rng);
	return s;
}
function drawZones(format, teams, rng) {
	regularPhaseShape(format);
	if (teams.length !== format.teams) throw new Error(`the regular phase needs a field of ${format.teams} clubs (received ${teams.length})`);
	if (format.zones === 1) return void 0;
	const others = teams.map((_, index) => index).slice(1).sort((x, y) => teams[y].ratings.overall - teams[x].ratings.overall);
	const zones = [[0], [others[0]]];
	for (let i = 1; i + 1 < others.length; i += 2) {
		const first = rng() < .5 ? 0 : 1;
		zones[first].push(others[i]);
		zones[1 - first].push(others[i + 1]);
	}
	return zones;
}
function regularPhaseFixtures(format, zones, rng) {
	if (!zones) return format.zoneLegs === 2 ? doubleRoundRobin(format.teams) : singleRoundRobin(format.teams);
	return twoZoneRoundRobin(shuffle(zones[0], rng), shuffle(zones[1], rng), format.zoneLegs, format.interzoneRounds);
}
function regularPhaseSchedule(format, teams, rng) {
	const zones = drawZones(format, teams, rng);
	const fixtures = shuffle(regularPhaseFixtures(format, zones, rng), rng).map((round) => shuffle(round, rng));
	return zones ? {
		zones,
		fixtures
	} : { fixtures };
}
function zoneStandings(s) {
	if (!s.zones) return [sortTable(s.table, s.league)];
	return s.zones.map((zone) => sortTable(zone.map((team) => s.table[team]), s.league));
}
function startSeasonMode(s, rng) {
	s.phase = "league";
	s.fixtures = [];
	s.seasonSchedule = buildSeasonSchedule(s, rng);
	s.round = 0;
}
function startChampionsMode(s) {
	s.phase = "league";
	s.fixtures = [];
	s.seasonSchedule = buildChampionsSchedule(s);
	s.round = 0;
}
function activeRows(table, teams) {
	const allow = teams ? new Set(teams) : null;
	return table.filter((row) => (allow ? allow.has(row.team) : true) && row.w + row.d + row.l > 0);
}
function seasonTable(s, key) {
	return key === "league" ? s.table : s.seasonTables?.[key];
}
function seasonCompetitionTable(s, key) {
	const table = seasonTable(s, key);
	if (!table) return [];
	return sortTable(activeRows(table, s.seasonCompetitionTeams?.[key]), key === "league" ? s.league : void 0);
}
function applyFixtureTables(s, f, home, away, score) {
	if (f.table) applyResult(s.table, home, away, score);
	if (f.tableKey) {
		const table = seasonTable(s, f.tableKey);
		if (table) applyResult(table, home, away, score);
	}
}
function dropFutureCompetitionFixtures(s, key) {
	if (!s.seasonSchedule) return;
	s.seasonSchedule = s.seasonSchedule.filter((f, i) => i <= s.round || seasonFixtureCompetition(f.label, s.league) !== key);
}
function dropFutureCompetitionFixturesWhere(s, key, pred) {
	if (!s.seasonSchedule) return;
	s.seasonSchedule = s.seasonSchedule.filter((f, i) => i <= s.round || seasonFixtureCompetition(f.label, s.league) !== key || !pred(f));
}
function declineSeasonWorldCup(s) {
	s.worldCupDraftDone = true;
	s.worldCupDeclined = true;
	if (s.seasonSchedule) s.seasonSchedule = s.seasonSchedule.filter((f, i) => i < s.round || seasonFixtureCompetition(f.label, s.league) !== "worldCup");
	if (s.seasonSchedule && s.round >= s.seasonSchedule.length) finishSeasonMode(s);
}
function seasonFixtureMode(s, f) {
	const key = seasonFixtureCompetition(f.label, s.league);
	if (key === "worldCup") return "worldcup";
	if (key === "domesticCup" || key === "continental") return seasonCompetitionsFor(s.league)[key].mode;
	return s.mode;
}
function singleFixtureNeedsExtraTime(mode) {
	return mode === "worldcup" || mode === "euro" || mode === "copaamerica" || mode === "clubworldcup" || mode === "facup" || mode === "libertadores" || mode === "sudamericana" || mode === "champions";
}
function applySeasonKnockoutOutcome(s, f, m, rng) {
	if (!f.tieId || !f.tieLeg) return;
	const key = seasonFixtureCompetition(f.label, s.league);
	const totals = scoreTotals(m);
	const prev = s.seasonTieScores?.[f.tieId] ?? {
		key,
		gf: 0,
		ga: 0
	};
	const next = {
		key,
		gf: prev.gf + totals.gf,
		ga: prev.ga + totals.ga
	};
	s.seasonTieScores = {
		...s.seasonTieScores ?? {},
		[f.tieId]: next
	};
	if (f.tieLeg !== 2) return;
	const single = !f.label.includes("— ida") && !f.label.includes("— volta");
	if (next.gf === next.ga && !m.pens) {
		const mode = seasonFixtureMode(s, f);
		const aggregateNeedsExtraTime = !single && mode === "champions";
		if (single && singleFixtureNeedsExtraTime(mode) || aggregateNeedsExtraTime) {
			const home = f.home;
			const away = f.away;
			const et = simExtraTime(fixtureTeam(s, home, f.label), fixtureTeam(s, away, f.label), rng, neutralVenueForSeasonFixture(s, f));
			const us = home === s.userIndex ? et.homeGoals : et.awayGoals;
			const them = home === s.userIndex ? et.awayGoals : et.homeGoals;
			const tie = {
				a: s.userIndex,
				b: m.opponent,
				g1: m.score,
				et: {
					a: us,
					b: them
				}
			};
			m.et = {
				us,
				them
			};
			foldExtraTime(s, m, tie, m.opponent, rng, f.label);
			next.gf += us;
			next.ga += them;
			s.seasonTieScores = {
				...s.seasonTieScores ?? {},
				[f.tieId]: next
			};
		}
		if (next.gf === next.ga) {
			const shootout = runShootoutWithXI(s.userIndex, m.opponent, fixtureXI(s, s.userIndex, f.label), fixtureXI(s, m.opponent, f.label), rng);
			m.pens = {
				won: shootout.winner === s.userIndex,
				us: shootout.a,
				them: shootout.b
			};
			m.shootout = shootout.kicks.map((k) => ({
				side: k.side === "a" ? "us" : "them",
				taker: k.taker,
				scored: k.scored
			}));
		}
	}
	const lost = next.gf < next.ga || next.gf === next.ga && userMatchOutcome(m) === "loss";
	if (!single) m.aggregate = {
		us: next.gf,
		them: next.ga
	};
	m.tieOutcome = lost ? "eliminated" : f.label.includes("FINAL") ? "champion" : "advanced";
	if (!lost) return;
	s.seasonEliminated = {
		...s.seasonEliminated ?? {},
		[key]: true
	};
	dropFutureCompetitionFixtures(s, key);
}
function tablePosition(s, key) {
	return seasonCompetitionTable(s, key).findIndex((row) => row.team === s.userIndex) + 1;
}
function setSeasonFixtureOpponent(s, f, opponent) {
	const userHome = f.home === s.userIndex;
	f.home = userHome ? s.userIndex : opponent;
	f.away = userHome ? opponent : s.userIndex;
}
function adjacentPairsBySeedOrder(seedOrder, winners) {
	assertEvenUniqueField("adjacent knockout round", winners);
	const pos = (t) => seedOrder.indexOf(t);
	const ties = [];
	for (let i = 0; i < winners.length; i += 2) {
		const [x, y] = [winners[i], winners[i + 1]];
		const a = pos(x) <= pos(y) ? x : y;
		ties.push({
			a,
			b: a === x ? y : x
		});
	}
	return ties;
}
function simulateChampionsPathOpponents(s, seedOrder, startStage, ties, rng) {
	const path = [];
	let stage = startStage;
	let current = ties;
	while (true) {
		const winners = [];
		for (const tie of current) if (tie.a === s.userIndex || tie.b === s.userIndex) {
			path.push({
				stage,
				opponent: tie.a === s.userIndex ? tie.b : tie.a
			});
			tie.winner = s.userIndex;
			winners.push(s.userIndex);
		} else winners.push(simulateNonUserTwoLegTie(s, tie, rng, "champions", false));
		if (stage === "final") return path;
		const next = NEXT_STAGE[stage];
		current = stage === "championsplayoff" ? championsRound16Ties(seedOrder, winners, rng) : adjacentPairsBySeedOrder(seedOrder, winners);
		stage = next;
	}
}
function applySeasonChampionsDraw(s, rng) {
	const seedOrder = seasonCompetitionTable(s, "continental").map((row) => row.team);
	const position = seedOrder.indexOf(s.userIndex) + 1;
	if (position <= 0 || position > 24) {
		s.seasonEliminated = {
			...s.seasonEliminated ?? {},
			continental: true
		};
		dropFutureCompetitionFixtures(s, "continental");
		return;
	}
	const playoffTies = championsPlayoffTies(seedOrder, rng);
	const directRound16 = position <= 8;
	const path = directRound16 ? simulateChampionsPathOpponents(s, seedOrder, "round16", championsRound16Ties(seedOrder, playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng, "champions", false)), rng), rng) : simulateChampionsPathOpponents(s, seedOrder, directRound16 ? "round16" : "championsplayoff", playoffTies, rng);
	if (directRound16) dropFutureCompetitionFixturesWhere(s, "continental", (fixture) => fixture.label.includes("play-off"));
	const labelForStage = (stage) => stage === "championsplayoff" ? "play-off" : stage === "round16" ? "oitavas" : stage === "quarterfinals" ? "quartas" : stage === "semifinals" ? "semifinal" : "FINAL";
	for (const item of path) {
		const stageLabelText = labelForStage(item.stage);
		for (const f of s.seasonSchedule ?? []) {
			if (seasonFixtureCompetition(f.label, s.league) !== "continental") continue;
			if (stageLabelText === "FINAL" ? f.label === "Champions · FINAL" : f.label.includes(`Champions · ${stageLabelText}`)) setSeasonFixtureOpponent(s, f, item.opponent);
		}
	}
}
function applySeasonPhaseOutcome(s, f, m, rng) {
	applySeasonKnockoutOutcome(s, f, m, rng);
	const key = seasonFixtureCompetition(f.label, s.league);
	const continentalFormat = leagueProfile(s.league).season ? seasonCalendarCompetitionsFor(s.league).continental.format : void 0;
	if (key === "continental" && continentalFormat === "groups" && f.label.includes("grupos")) {
		if (s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === "continental" && match.label.includes("grupos")).length >= 6 && tablePosition(s, "continental") > 2) {
			s.seasonEliminated = {
				...s.seasonEliminated ?? {},
				continental: true
			};
			dropFutureCompetitionFixtures(s, "continental");
		}
	}
	if (key === "continental" && continentalFormat === "leaguePhase" && f.label.includes("fase de liga")) {
		if (s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === "continental" && match.label.includes("fase de liga")).length >= 8) {
			const pos = tablePosition(s, "continental");
			if (pos <= 0 || pos > 24) {
				s.seasonEliminated = {
					...s.seasonEliminated ?? {},
					continental: true
				};
				dropFutureCompetitionFixtures(s, "continental");
			} else applySeasonChampionsDraw(s, rng);
		}
	}
	if (key === "worldCup" && f.label.includes("grupos")) {
		if (s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === "worldCup" && match.label.includes("grupos")).length >= 3 && tablePosition(s, "worldCup") > 2) {
			s.seasonEliminated = {
				...s.seasonEliminated ?? {},
				worldCup: true
			};
			dropFutureCompetitionFixtures(s, "worldCup");
		}
	}
}
function championsParticipants(s, opponents) {
	return [s.userIndex, ...strongFirst(s, opponents).slice(0, 35)];
}
function championsPots(s, participants) {
	const others = strongFirst(s, participants.filter((team) => team !== s.userIndex));
	return [
		[s.userIndex, ...others.slice(0, 8)],
		others.slice(8, 17),
		others.slice(17, 26),
		others.slice(26, 35)
	];
}
var CHAMPIONS_LEAGUE_PHASE_TEMPLATE = [
	[
		7,
		0,
		6,
		1,
		2,
		11,
		5,
		3,
		8,
		4,
		9,
		14,
		22,
		10,
		12,
		17,
		13,
		26,
		21,
		15,
		18,
		16,
		23,
		19,
		20,
		27,
		24,
		28,
		25,
		34,
		29,
		35,
		30,
		32,
		33,
		31
	],
	[
		0,
		5,
		1,
		7,
		18,
		2,
		11,
		3,
		4,
		21,
		6,
		29,
		17,
		8,
		34,
		9,
		16,
		10,
		12,
		24,
		23,
		13,
		35,
		14,
		32,
		15,
		19,
		22,
		28,
		20,
		30,
		25,
		31,
		26,
		27,
		33
	],
	[
		0,
		10,
		1,
		24,
		2,
		6,
		3,
		18,
		30,
		4,
		5,
		35,
		29,
		7,
		8,
		23,
		15,
		9,
		17,
		11,
		14,
		12,
		13,
		33,
		16,
		28,
		19,
		31,
		20,
		25,
		21,
		26,
		32,
		22,
		34,
		27
	],
	[
		34,
		0,
		1,
		17,
		2,
		22,
		3,
		9,
		10,
		4,
		31,
		5,
		6,
		15,
		25,
		7,
		8,
		14,
		19,
		11,
		12,
		29,
		13,
		16,
		24,
		18,
		26,
		20,
		27,
		21,
		33,
		23,
		32,
		28,
		35,
		30
	],
	[
		14,
		0,
		9,
		1,
		2,
		34,
		3,
		30,
		19,
		4,
		13,
		5,
		24,
		6,
		7,
		26,
		8,
		33,
		10,
		31,
		11,
		32,
		28,
		12,
		15,
		35,
		27,
		16,
		20,
		17,
		18,
		23,
		25,
		21,
		22,
		29
	],
	[
		0,
		19,
		1,
		28,
		4,
		2,
		3,
		8,
		5,
		12,
		6,
		25,
		16,
		7,
		9,
		27,
		10,
		21,
		11,
		13,
		14,
		30,
		15,
		20,
		17,
		34,
		18,
		32,
		22,
		24,
		23,
		35,
		26,
		33,
		31,
		29
	],
	[
		0,
		27,
		23,
		1,
		15,
		2,
		26,
		3,
		4,
		16,
		5,
		20,
		12,
		6,
		7,
		32,
		21,
		8,
		24,
		9,
		33,
		10,
		11,
		25,
		30,
		13,
		14,
		22,
		31,
		17,
		35,
		18,
		29,
		19,
		28,
		34
	],
	[
		20,
		0,
		33,
		1,
		32,
		2,
		35,
		3,
		4,
		31,
		22,
		5,
		27,
		6,
		7,
		13,
		28,
		8,
		9,
		18,
		10,
		15,
		29,
		11,
		25,
		12,
		26,
		14,
		16,
		19,
		17,
		23,
		21,
		30,
		34,
		24
	]
];
function championsLeaguePhaseRounds(s, participants) {
	const seeded = championsPots(s, participants).flat();
	if (seeded.length !== 36 || new Set(seeded).size !== 36) throw new Error(`Champions league phase requires 36 unique participants (received ${new Set(seeded).size})`);
	return CHAMPIONS_LEAGUE_PHASE_TEMPLATE.map((template) => {
		const fixtures = [];
		for (let i = 0; i < template.length; i += 2) fixtures.push({
			home: seeded[template[i]],
			away: seeded[template[i + 1]]
		});
		return fixtures;
	});
}
function buildChampionsSchedule(s) {
	const participants = championsParticipants(s, s.teams.map((_, i) => i).filter((i) => i !== s.userIndex));
	s.seasonTables = {
		...s.seasonTables ?? {},
		continental: emptyTable(s.teams.length)
	};
	s.seasonCompetitionTeams = {
		...s.seasonCompetitionTeams ?? {},
		continental: participants
	};
	const fixture = (opponent, home, label, tableKey, roundFixtures) => ({
		home: home ? s.userIndex : opponent,
		away: home ? opponent : s.userIndex,
		label,
		table: false,
		tableKey,
		roundFixtures
	});
	return championsLeaguePhaseRounds(s, participants).map((roundFixtures, i) => {
		const userFixture = roundFixtures.find((f) => f.home === s.userIndex || f.away === s.userIndex);
		const home = userFixture.home === s.userIndex;
		return fixture(home ? userFixture.away : userFixture.home, home, `Champions · fase de liga · ${i + 1}ª rodada`, "continental", roundFixtures);
	});
}
function championsDrawPair(seedOrder, rng, seededPositions, unseededPositions) {
	const seeded = shuffle(seededPositions.map((pos) => seedOrder[pos - 1]), rng);
	const unseeded = shuffle(unseededPositions.map((pos) => seedOrder[pos - 1]), rng);
	return [{
		a: seeded[0],
		b: unseeded[0]
	}, {
		a: seeded[1],
		b: unseeded[1]
	}];
}
function championsPlayoffTies(seedOrder, rng) {
	const pairI = championsDrawPair(seedOrder, rng, [9, 10], [23, 24]);
	const pairII = championsDrawPair(seedOrder, rng, [11, 12], [21, 22]);
	const pairIII = championsDrawPair(seedOrder, rng, [13, 14], [19, 20]);
	const pairIV = championsDrawPair(seedOrder, rng, [15, 16], [17, 18]);
	return [
		pairIV[0],
		pairI[0],
		pairIII[0],
		pairII[0],
		pairIV[1],
		pairI[1],
		pairIII[1],
		pairII[1]
	];
}
function championsRound16Ties(seedOrder, playoffWinners, rng) {
	const ties = Array.from({ length: 8 });
	const placeSeededPair = (seededPositions, slots) => {
		const seeded = shuffle(seededPositions.map((pos) => seedOrder[pos - 1]), rng);
		ties[slots[0]] = {
			a: seeded[0],
			b: playoffWinners[slots[0]]
		};
		ties[slots[1]] = {
			a: seeded[1],
			b: playoffWinners[slots[1]]
		};
	};
	placeSeededPair([1, 2], [0, 4]);
	placeSeededPair([7, 8], [1, 5]);
	placeSeededPair([3, 4], [2, 6]);
	placeSeededPair([5, 6], [3, 7]);
	return ties.map((tie) => tie);
}
function simulateNonUserTwoLegTie(s, tie, rng, mode = s.mode, record = true, neutral = false) {
	const first = simMatch(s.teams[tie.b], s.teams[tie.a], rng, false, neutral);
	tie.g1 = first;
	if (record) {
		updateForm(s, tie.b, tie.a, first);
		recordGoals(s, tie.b, first.homeGoals, rng);
		recordGoals(s, tie.a, first.awayGoals, rng);
	}
	const second = simMatch(s.teams[tie.a], s.teams[tie.b], rng, false, neutral);
	tie.g2 = second;
	if (record) {
		updateForm(s, tie.a, tie.b, second);
		recordGoals(s, tie.a, second.homeGoals, rng);
		recordGoals(s, tie.b, second.awayGoals, rng);
	}
	decideTwoLeg(s, tie, rng, mode);
	return tie.winner;
}
function simulateNonUserSingleTie(s, tie, rng, mode = s.mode, record = true, neutral = false) {
	const score = simMatch(s.teams[tie.b], s.teams[tie.a], rng, false, neutral);
	tie.g1 = score;
	if (record) {
		updateForm(s, tie.b, tie.a, score);
		recordGoals(s, tie.b, score.homeGoals, rng);
		recordGoals(s, tie.a, score.awayGoals, rng);
	}
	decideSingle(s, tie, rng, mode, neutral);
	return tie.winner;
}
function finishChampionsLeaguePhase(s, rng) {
	const seedOrder = seasonCompetitionTable(s, "continental").map((row) => row.team);
	const position = seedOrder.indexOf(s.userIndex) + 1;
	if (position <= 0 || position > 24) {
		s.phase = "failed";
		return;
	}
	const playoffTies = championsPlayoffTies(seedOrder, rng);
	s.phase = "playoffs";
	if (position <= 8) {
		s.playoffs = {
			stage: "round16",
			leg: 1,
			seedOrder,
			entrants: {},
			bracketLock: "round16",
			ties: championsRound16Ties(seedOrder, playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng)), rng),
			rounds: [{
				stage: "championsplayoff",
				ties: playoffTies.map((t) => ({ ...t }))
			}]
		};
		return;
	}
	s.playoffs = {
		stage: "championsplayoff",
		leg: 1,
		seedOrder,
		entrants: {},
		bracketLock: "round16",
		ties: playoffTies
	};
}
var uniqueIds = (ids) => [...new Set(ids)];
function requireUniqueOpponents(label, ids, required, userIndex) {
	const unique = uniqueIds(ids.filter((id) => id !== userIndex));
	if (unique.length < required) throw new Error(`${label} requires at least ${required} unique opponents (received ${unique.length})`);
	return unique;
}
function seasonDomesticCupField(s, opponents) {
	const size = seasonCalendarFor(s.league).domesticCupFieldSize;
	const primary = strongFirst(s, uniqueIds(opponents.filter((id) => id !== s.userIndex)));
	const primarySet = new Set(primary);
	const fallback = strongFirst(s, s.teams.map((_, i) => i).filter((i) => i !== s.userIndex && !primarySet.has(i)));
	return [s.userIndex, ...uniqueIds([...primary, ...fallback]).slice(0, size - 1)];
}
function seasonCupStageLabel(stage) {
	return stage === "phase5" ? "5ª fase" : stage === "faround3" ? "3ª fase" : stage === "faround4" ? "4ª fase" : stage === "faround5" ? "5ª fase" : stage === "round16" ? "oitavas" : stage === "quarterfinals" ? "quartas" : stage === "semifinals" ? "semifinal" : "FINAL";
}
function simulateSeasonDomesticCupPath(s, participants, rng) {
	const mode = seasonCalendarCompetitionsFor(s.league).domesticCup.mode;
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	const path = [];
	let stage = seasonCalendarFor(s.league).domesticCupEntryStage;
	let current = buildFixedBracket(s, participants, rng);
	while (true) {
		const winners = [];
		for (const tie of current) if (tie.a === s.userIndex || tie.b === s.userIndex) {
			path.push({
				stage,
				opponent: tie.a === s.userIndex ? tie.b : tie.a
			});
			tie.winner = s.userIndex;
			winners.push(s.userIndex);
		} else winners.push(singleLegStage(stage, mode) ? simulateNonUserSingleTie(s, tie, rng, mode, false, neutralVenueForClubFinal(mode, stage)) : simulateNonUserTwoLegTie(s, tie, rng, mode, false));
		if (stage === "final") return path;
		stage = NEXT_STAGE[stage];
		current = adjacentPairsBySeedOrder(seedOrder, winners);
	}
}
function buildSeasonSchedule(s, rng) {
	const isWorldCupTeam = (team) => team.sourceLeague ? team.sourceLeague === "wc2026" : team.id.startsWith("2026-");
	const allOpponents = s.teams.map((team, i) => ({
		team,
		i
	})).filter(({ i }) => i !== s.userIndex);
	const marked = (key) => allOpponents.filter(({ team }) => team.seasonCompetition === key).map(({ i }) => i);
	const clubOpponents = allOpponents.filter(({ team }) => !isWorldCupTeam(team)).map(({ i }) => i);
	const worldOpponents = allOpponents.filter(({ team }) => isWorldCupTeam(team)).map(({ i }) => i);
	const calendarProfile = seasonCalendarFor(s.league);
	const competitions = seasonCalendarCompetitionsFor(s.league);
	const leagueRivals = calendarProfile.leagueTeams - 1;
	const fallbackLeagueOpponents = clubOpponents.slice(0, leagueRivals);
	const leagueOpponents = requireUniqueOpponents("Season league calendar", marked("league").length ? marked("league") : fallbackLeagueOpponents, leagueRivals, s.userIndex);
	const domesticOpponents = requireUniqueOpponents("Season domestic cup field", marked("domesticCup").length ? marked("domesticCup") : calendarProfile.untaggedOpponents === "split" ? clubOpponents.slice(0, calendarProfile.domesticCupOpponents) : clubOpponents, calendarProfile.domesticCupOpponents, s.userIndex);
	const continentalOpponents = requireUniqueOpponents("Season continental calendar", marked("continental").length ? marked("continental") : calendarProfile.untaggedOpponents === "split" && clubOpponents.length > leagueRivals ? clubOpponents.slice(leagueRivals, leagueRivals + calendarProfile.continentalOpponents) : clubOpponents, calendarProfile.continentalOpponents, s.userIndex);
	const seasonWorldOpponents = requireUniqueOpponents("Season World Cup calendar", marked("worldCup").length ? marked("worldCup") : worldOpponents, 8, s.userIndex);
	const wrap = (ids, i) => ids[i % ids.length];
	let continentalCursor = 0;
	let worldCursor = 0;
	const takeContinental = () => wrap(continentalOpponents, continentalCursor++);
	const takeWorld = () => wrap(seasonWorldOpponents, worldCursor++);
	const fixture = (opponent, home, label, table = false, tableKey, roundFixtures, tieId, tieLeg) => ({
		home: home ? s.userIndex : opponent,
		away: home ? opponent : s.userIndex,
		label,
		table,
		tableKey,
		roundFixtures,
		tieId,
		tieLeg
	});
	const leagueName = competitions.league.label;
	const cupName = competitions.domesticCup.label;
	const continentalName = competitions.continental.label;
	const leaguePhase = competitions.continental.format === "leaguePhase";
	s.seasonTables = {
		...s.seasonTables ?? {},
		continental: emptyTable(s.teams.length),
		worldCup: emptyTable(s.teams.length)
	};
	const mapRound = (teams, round) => round.map((x) => ({
		home: teams[x.home],
		away: teams[x.away]
	}));
	const leagueTeams = [s.userIndex, ...leagueOpponents.slice(0, leagueRivals)];
	const league = doubleRoundRobin(calendarProfile.leagueTeams).map((round, i) => {
		const roundFixtures = mapRound(leagueTeams, round);
		const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex);
		const home = f.home === s.userIndex;
		return fixture(home ? f.away : f.home, home, `${leagueName} · ${i + 1}ª rodada`, true, void 0, roundFixtures);
	});
	const domesticCupTeams = seasonDomesticCupField(s, domesticOpponents);
	const cupMode = competitions.domesticCup.mode;
	const cup = simulateSeasonDomesticCupPath(s, domesticCupTeams, rng).flatMap((item, idx) => {
		const stage = seasonCupStageLabel(item.stage);
		const tieId = `domestic-${idx}`;
		return singleLegStage(item.stage, cupMode) ? [fixture(item.opponent, idx % 2 === 0, `${cupName} · ${stage}`, false, void 0, void 0, tieId, 2)] : [fixture(item.opponent, false, `${cupName} · ${stage} — ida`, false, void 0, void 0, tieId, 1), fixture(item.opponent, true, `${cupName} · ${stage} — volta`, false, void 0, void 0, tieId, 2)];
	});
	const championsTeams = leaguePhase ? championsParticipants(s, continentalOpponents) : [];
	const championsRounds = leaguePhase ? championsLeaguePhaseRounds(s, championsTeams) : [];
	if (leaguePhase) s.seasonCompetitionTeams = {
		...s.seasonCompetitionTeams ?? {},
		league: uniqueIds([s.userIndex, ...leagueOpponents]),
		domesticCup: domesticCupTeams,
		continental: championsTeams,
		worldCup: uniqueIds([s.userIndex, ...seasonWorldOpponents])
	};
	else s.seasonCompetitionTeams = {
		...s.seasonCompetitionTeams ?? {},
		league: uniqueIds([s.userIndex, ...leagueOpponents]),
		domesticCup: domesticCupTeams,
		continental: uniqueIds([s.userIndex, ...continentalOpponents]),
		worldCup: uniqueIds([s.userIndex, ...seasonWorldOpponents])
	};
	const continental = leaguePhase ? [
		...championsRounds.map((roundFixtures, i) => {
			const userFixture = roundFixtures.find((f) => f.home === s.userIndex || f.away === s.userIndex);
			const home = userFixture.home === s.userIndex;
			return fixture(home ? userFixture.away : userFixture.home, home, `${continentalName} · fase de liga · ${i + 1}ª rodada`, false, "continental", roundFixtures);
		}),
		...[
			["play-off", 0],
			["oitavas", 1],
			["quartas", 2],
			["semifinal", 3]
		].flatMap(([stage, idx]) => {
			const opponent = takeContinental();
			const tieId = `continental-${idx}`;
			return [fixture(opponent, false, `${continentalName} · ${stage} — ida`, false, void 0, void 0, tieId, 1), fixture(opponent, true, `${continentalName} · ${stage} — volta`, false, void 0, void 0, tieId, 2)];
		}),
		fixture(takeContinental(), true, `${continentalName} · FINAL`, false, void 0, void 0, "continental-4", 2)
	] : (() => {
		const groupOpp = [
			takeContinental(),
			takeContinental(),
			takeContinental()
		];
		const groupTeams = [s.userIndex, ...groupOpp];
		return [
			...libertadoresGroupFixtures().map((round, i) => {
				const roundFixtures = mapRound(groupTeams, round);
				const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex);
				const home = f.home === s.userIndex;
				return fixture(home ? f.away : f.home, home, `${continentalName} · grupos · ${i + 1}ª rodada`, false, "continental", roundFixtures);
			}),
			...[
				["oitavas", 0],
				["quartas", 1],
				["semifinal", 2]
			].flatMap(([stage, idx]) => {
				const opponent = takeContinental();
				const tieId = `continental-${idx}`;
				return [fixture(opponent, false, `${continentalName} · ${stage} — ida`, false, void 0, void 0, tieId, 1), fixture(opponent, true, `${continentalName} · ${stage} — volta`, false, void 0, void 0, tieId, 2)];
			}),
			fixture(takeContinental(), true, `${continentalName} · FINAL`, false, void 0, void 0, "continental-3", 2)
		];
	})();
	const worldGroupOpp = [
		takeWorld(),
		takeWorld(),
		takeWorld()
	];
	const worldGroupTeams = [s.userIndex, ...worldGroupOpp];
	const worldCup = [...singleRoundRobin(4).map((round, i) => {
		const roundFixtures = mapRound(worldGroupTeams, round);
		const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex);
		const home = f.home === s.userIndex;
		return fixture(home ? f.away : f.home, home, `Copa do Mundo · grupos · ${i + 1}ª rodada`, false, "worldCup", roundFixtures);
	}), ...[
		"16 avos",
		"oitavas",
		"quartas",
		"semifinal",
		"FINAL"
	].map((stage, i) => fixture(takeWorld(), i % 2 === 0, `Copa do Mundo · ${stage}`, false, void 0, void 0, `worldCup-${i}`, 2))];
	const cupAt = new Map(calendarProfile.domesticCupAfterLeagueRound.map(([round, index]) => [round, index]));
	const contAt = new Map(calendarProfile.continentalAfterLeagueRound.map(([round, index]) => [round, index]));
	const worldCupAt = calendarProfile.worldCupAfterLeagueRound;
	const calendar = [];
	for (let i = 0; i < league.length; i++) {
		calendar.push(league[i]);
		const c = cupAt.get(i);
		if (c !== void 0 && cup[c]) calendar.push(cup[c]);
		const k = contAt.get(i);
		if (k !== void 0) calendar.push(continental[k]);
		if (worldCupAt === i) calendar.push(...worldCup);
	}
	if (worldCupAt === null) calendar.push(...worldCup);
	return calendar;
}
function startSeededGroupStage(s, rng) {
	const groupCount = s.teams.length / 4;
	const others = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall).filter((i) => i !== s.userIndex);
	const pots = [];
	for (let p = 0; p < 4; p++) {
		const slice = p === 0 ? [s.userIndex, ...others.slice(0, groupCount - 1)] : others.slice(p * groupCount - 1, (p + 1) * groupCount - 1);
		pots.push(shuffle(slice, rng));
	}
	const groups = Array.from({ length: groupCount }, (_, g) => ({
		teams: [
			pots[0][g],
			pots[1][g],
			pots[2][g],
			pots[3][g]
		],
		table: emptyTable(4)
	}));
	const userGroup = groups.findIndex((grp) => grp.teams.includes(s.userIndex));
	s.phase = "league";
	s.groups = {
		groups,
		userGroup,
		fixtures: s.mode === "libertadores" || s.mode === "sudamericana" ? libertadoresGroupFixtures() : singleRoundRobin(4),
		round: 0
	};
}
function startCup(s) {
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	const opp = s.teams.map((_, i) => i).filter((i) => i !== s.userIndex).sort((a, b) => s.teams[a].ratings.overall - s.teams[b].ratings.overall);
	let cursor = 15;
	const take = (n) => opp.slice(cursor, cursor += n);
	const entrants = {
		phase1: [s.userIndex, ...opp.slice(0, 15)],
		phase2: take(8),
		phase3: take(8),
		phase4: take(8),
		phase5: take(24)
	};
	s.phase = "playoffs";
	s.playoffs = {
		stage: "phase1",
		leg: 1,
		seedOrder,
		entrants,
		bracketLock: "round16",
		ties: pairPhase(s, entrants.phase1, [])
	};
}
var FA_ROUND1 = 64;
function startFACup(s) {
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	const opp = s.teams.map((_, i) => i).filter((i) => i !== s.userIndex).sort((a, b) => s.teams[a].ratings.overall - s.teams[b].ratings.overall);
	const entrants = {
		faround1: [s.userIndex, ...opp.slice(0, FA_ROUND1 - 1)],
		faround3: opp.slice(FA_ROUND1 - 1, 111)
	};
	s.phase = "playoffs";
	s.playoffs = {
		stage: "faround1",
		leg: 1,
		seedOrder,
		entrants,
		bracketLock: "faround3",
		ties: pairPhase(s, entrants.faround1, [])
	};
}
var strongFirst = (s, ids) => [...ids].sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
function assertEvenUniqueField(label, ids) {
	if (ids.length < 2 || ids.length % 2 !== 0) throw new Error(`${label} requires an even field of at least 2 teams (received ${ids.length})`);
	const unique = new Set(ids);
	if (unique.size !== ids.length) throw new Error(`${label} requires unique teams (received ${unique.size} unique of ${ids.length})`);
}
function pairBySeed(ordered) {
	assertEvenUniqueField("pairBySeed", ordered);
	const ties = [];
	for (let i = 0; i < ordered.length / 2; i++) ties.push({
		a: ordered[i],
		b: ordered[ordered.length - 1 - i]
	});
	return ties;
}
function pairPhase(s, fresh, carry) {
	return pairBySeed(strongFirst(s, [...fresh, ...carry]));
}
function bracketSlots(n) {
	let seeds = [1, 2];
	while (seeds.length < n) {
		const m = seeds.length * 2;
		const next = [];
		for (const sd of seeds) next.push(sd, m + 1 - sd);
		seeds = next;
	}
	return seeds.map((sd) => sd - 1);
}
function buildFixedBracket(s, ids, rng) {
	if (ids.length < 2 || (ids.length & ids.length - 1) !== 0) throw new Error(`buildFixedBracket requires a power-of-two field of at least 2 teams (received ${ids.length})`);
	if (new Set(ids).size !== ids.length) throw new Error(`buildFixedBracket requires unique teams (received ${new Set(ids).size} unique of ${ids.length})`);
	const ordered = strongFirst(s, ids);
	const band = Math.max(1, Math.ceil(ordered.length / 4));
	const banded = [];
	for (let b = 0; b * band < ordered.length; b++) banded.push(...shuffle(ordered.slice(b * band, b * band + band), rng));
	const slots = bracketSlots(ordered.length).map((seed) => banded[seed]);
	const ties = [];
	for (let i = 0; i < slots.length; i += 2) ties.push({
		a: slots[i],
		b: slots[i + 1]
	});
	return ties;
}
function adjacentPairs(s, winners) {
	assertEvenUniqueField("adjacent knockout round", winners);
	const pos = (t) => s.playoffs.seedOrder.indexOf(t);
	const ties = [];
	for (let i = 0; i < winners.length; i += 2) {
		const [x, y] = [winners[i], winners[i + 1]];
		const a = pos(x) <= pos(y) ? x : y;
		ties.push({
			a,
			b: a === x ? y : x
		});
	}
	return ties;
}
var NEXT_STAGE = {
	phase1: "phase2",
	phase2: "phase3",
	phase3: "phase4",
	phase4: "phase5",
	phase5: "round16",
	faround1: "faround2",
	faround2: "faround3",
	faround3: "faround4",
	faround4: "faround5",
	faround5: "quarterfinals",
	wcround32: "round16",
	championsplayoff: "round16",
	playoff: "round16",
	round16: "quarterfinals",
	quarterfinals: "semifinals",
	semifinals: "final",
	final: "final"
};
var STAGE_ORDER = {
	phase1: 0,
	phase2: 1,
	phase3: 2,
	phase4: 3,
	phase5: 4,
	faround1: 0,
	faround2: 1,
	faround3: 2,
	faround4: 3,
	faround5: 4,
	wcround32: 4,
	championsplayoff: 4,
	playoff: 4,
	round16: 5,
	quarterfinals: 6,
	semifinals: 7,
	final: 8
};
function isSeasonWorldCupFixture(s, label) {
	return s.mode === "season" && seasonFixtureCompetition(label, s.league) === "worldCup";
}
function fixtureTeam(s, teamIdx, label) {
	return teamIdx === s.userIndex && isSeasonWorldCupFixture(s, label) && s.worldCupTeam ? s.worldCupTeam : s.teams[teamIdx];
}
function fixtureXI(s, teamIdx, label) {
	return teamIdx === s.userIndex && isSeasonWorldCupFixture(s, label) && s.worldCupXI ? s.worldCupXI : s.xiByTeam[teamIdx];
}
function userXIForForm(s, label) {
	return label && isSeasonWorldCupFixture(s, label) && s.worldCupXI ? s.worldCupXI : s.xiByTeam[s.userIndex];
}
function enterSeasonWorldCupPlayerForm(s, label) {
	if (!label || !isSeasonWorldCupFixture(s, label) || s.clubPlayerFormBeforeWorldCup) return;
	s.clubPlayerFormBeforeWorldCup = { ...s.playerForm };
	s.playerForm = { ...s.worldCupPlayerForm ?? {} };
}
function restoreClubPlayerFormAfterWorldCup(s) {
	if (!s.clubPlayerFormBeforeWorldCup) return;
	const next = s.mode === "season" && s.phase === "league" ? s.seasonSchedule?.[s.round] : void 0;
	if (next && seasonFixtureCompetition(next.label, s.league) === "worldCup") return;
	s.worldCupPlayerForm = { ...s.playerForm };
	s.playerForm = { ...s.clubPlayerFormBeforeWorldCup };
	delete s.clubPlayerFormBeforeWorldCup;
	applyUserForm(s);
}
function recordGoals(s, teamIdx, goals, rng, xiOverride) {
	const xi = xiOverride ?? s.xiByTeam[teamIdx];
	const scorers = pickScorers(xi, goals, rng);
	const assists = scorers.map((sc) => pickAssist(xi, sc, rng));
	for (const sc of scorers) {
		const k = `${teamIdx}|${sc}`;
		s.goals[k] = (s.goals[k] ?? 0) + 1;
	}
	for (const as of assists) {
		if (!as) continue;
		const k = `${teamIdx}|${as}`;
		s.assists[k] = (s.assists[k] ?? 0) + 1;
	}
	return {
		scorers,
		assists
	};
}
function recordNamedGoal(s, teamIdx, scorer) {
	const k = `${teamIdx}|${scorer}`;
	s.goals[k] = (s.goals[k] ?? 0) + 1;
}
function updateForm(s, home, away, score, label) {
	const r = score.homeGoals > score.awayGoals ? 1 : score.homeGoals < score.awayGoals ? -1 : 0;
	const homeTeam = label ? fixtureTeam(s, home, label) : s.teams[home];
	const awayTeam = label ? fixtureTeam(s, away, label) : s.teams[away];
	homeTeam.form = .7 * homeTeam.form + r;
	awayTeam.form = .7 * awayTeam.form - r;
}
function formBonus(s, name) {
	return Math.max(-3, Math.min(3, Math.round(s.playerForm[name] ?? 0)));
}
function updatePlayerForm(s, m, label) {
	const xi = userXIForForm(s, label);
	for (const p of xi) s.playerForm[p.name] = (s.playerForm[p.name] ?? 0) * .85;
	const contributed = /* @__PURE__ */ new Set();
	for (const e of m.events) {
		if (e.team !== "user") continue;
		if (e.ownGoal) continue;
		s.playerForm[e.scorer] = Math.min(4, (s.playerForm[e.scorer] ?? 0) + 1.2);
		contributed.add(e.scorer);
		if (e.assist) {
			s.playerForm[e.assist] = Math.min(4, (s.playerForm[e.assist] ?? 0) + .5);
			contributed.add(e.assist);
		}
	}
	for (const p of xi) if (!contributed.has(p.name) && SECTOR[p.pos] === "atk") s.playerForm[p.name] = Math.max(-4, (s.playerForm[p.name] ?? 0) - .35);
}
function applyUserForm(s, label) {
	const seasonWorldCup = label && isSeasonWorldCupFixture(s, label) && s.worldCupTeam;
	const xi = userXIForForm(s, label).map((p) => ({
		...p,
		overall: Math.max(20, p.overall + formBonus(s, p.name))
	}));
	if (seasonWorldCup) s.worldCupTeam.ratings = ratingsFromXI(xi);
	else s.teams[s.userIndex].ratings = ratingsFromXI(xi);
}
function settleUserForm(s, m, label) {
	enterSeasonWorldCupPlayerForm(s, label);
	updatePlayerForm(s, m, label);
	applyUserForm(s, label);
}
function maybeArrestBruno(s, m, rng) {
	if (s.brunoArrested) return;
	const xi = s.xiByTeam[s.userIndex];
	const bruno = xi.find((p) => p.name === "Bruno" && p.pos === "GOL");
	if (!bruno || rng() >= .15) return;
	s.brunoArrested = true;
	const minute = 1 + Math.floor(rng() * 85);
	m.incidents = [
		...m.incidents ?? [],
		{
			minute,
			icon: "🚔",
			text: L("INACREDITÁVEL: a polícia entra em campo e leva o goleiro Bruno PRESO em pleno jogo. Fora da temporada.", "UNBELIEVABLE: the police walk onto the pitch and ARREST goalkeeper Bruno mid-match. Out for the season.", "INCREÍBLE: la policía entra a la cancha y se lleva al portero Bruno DETENIDO a media cancha. Fuera de la temporada.")
		},
		{
			minute: minute + 2,
			icon: "🧤",
			text: L("Entra Marcelo Lomba no gol — e fica com a camisa 1 pelo resto da campanha.", "Marcelo Lomba comes on in goal — and keeps the number 1 shirt for the rest of the campaign.", "Entra Marcelo Lomba al arco — y se queda con el dorsal 1 por el resto de la campaña.")
		}
	].sort((a, b) => a.minute - b.minute);
	s.xiByTeam[s.userIndex] = xi.map((p) => p === bruno ? {
		pos: "GOL",
		name: "Marcelo Lomba",
		overall: 68
	} : p);
	applyUserForm(s);
}
function buildUserMatch(opponent, home, score, label, ours, theirs, rng, penalty) {
	const blocked = new Set((penalty?.incidents ?? []).map((incident) => incident.minute));
	const eventMinute = () => {
		const candidate = 1 + Math.floor(rng() * 90);
		if (!blocked.has(candidate)) return candidate;
		for (let offset = 1; offset <= 89; offset++) {
			const later = candidate + offset;
			if (later <= 90 && !blocked.has(later)) return later;
			const earlier = candidate - offset;
			if (earlier >= 1 && !blocked.has(earlier)) return earlier;
		}
		return candidate;
	};
	const events = [
		...ours.scorers.map((name, i) => ({
			minute: eventMinute(),
			team: "user",
			scorer: name,
			assist: ours.assists[i] ?? void 0
		})),
		...theirs.scorers.map((name, i) => ({
			minute: eventMinute(),
			team: "opp",
			scorer: name,
			assist: theirs.assists[i] ?? void 0
		})),
		...penalty?.events ?? []
	].sort((a, b) => a.minute - b.minute);
	return {
		opponent,
		home,
		score,
		scorers: [...ours.scorers, ...penalty ? home ? penalty.homeScorers : penalty.awayScorers : []],
		oppScorers: [...theirs.scorers, ...penalty ? home ? penalty.awayScorers : penalty.homeScorers : []],
		events,
		label,
		incidents: penalty?.incidents
	};
}
function simulateUserMatchPenalties(s, home, away, score, rng, label) {
	if (home !== s.userIndex && away !== s.userIndex) return void 0;
	const userAtHome = home === s.userIndex;
	const result = simulatePenaltyIncidents([{
		team: userAtHome ? "user" : "opp",
		xi: label ? fixtureXI(s, home, label) : s.xiByTeam[home],
		opponentXI: label ? fixtureXI(s, away, label) : s.xiByTeam[away]
	}, {
		team: userAtHome ? "opp" : "user",
		xi: label ? fixtureXI(s, away, label) : s.xiByTeam[away],
		opponentXI: label ? fixtureXI(s, home, label) : s.xiByTeam[home]
	}], 0, 90, rng);
	if (result.goals.length === 0 && result.incidents.length === 0) return void 0;
	const homeScorers = [];
	const awayScorers = [];
	let homeGoals = 0;
	let awayGoals = 0;
	for (const goal of result.goals) if (goal.team === (userAtHome ? "user" : "opp")) {
		homeGoals++;
		homeScorers.push(goal.scorer);
		recordNamedGoal(s, home, goal.scorer);
	} else {
		awayGoals++;
		awayScorers.push(goal.scorer);
		recordNamedGoal(s, away, goal.scorer);
	}
	return {
		score: {
			homeGoals: score.homeGoals + homeGoals,
			awayGoals: score.awayGoals + awayGoals
		},
		homeScorers,
		awayScorers,
		events: result.goals,
		incidents: result.incidents
	};
}
function specialBlockedMinutes(penalty) {
	return new Set((penalty?.incidents ?? []).map((incident) => incident.minute));
}
function simulateUserMatchOwnGoals(s, home, away, score, rng, label, blockedMinutes) {
	if (home !== s.userIndex && away !== s.userIndex) return void 0;
	const userAtHome = home === s.userIndex;
	const events = simulateOwnGoalEvents([{
		team: userAtHome ? "user" : "opp",
		xi: label ? fixtureXI(s, home, label) : s.xiByTeam[home]
	}, {
		team: userAtHome ? "opp" : "user",
		xi: label ? fixtureXI(s, away, label) : s.xiByTeam[away]
	}], 1, 90, rng, blockedMinutes);
	if (events.length === 0) return void 0;
	let homeGoals = 0;
	let awayGoals = 0;
	for (const goal of events) if (goal.team === (userAtHome ? "user" : "opp")) homeGoals++;
	else awayGoals++;
	return {
		score: {
			homeGoals: score.homeGoals + homeGoals,
			awayGoals: score.awayGoals + awayGoals
		},
		homeScorers: [],
		awayScorers: [],
		events,
		incidents: []
	};
}
function mergeSpecialMatches(baseScore, ...parts) {
	const used = parts.filter((part) => !!part);
	if (used.length === 0) return void 0;
	return {
		score: used[used.length - 1].score ?? baseScore,
		homeScorers: used.flatMap((part) => part.homeScorers),
		awayScorers: used.flatMap((part) => part.awayScorers),
		events: used.flatMap((part) => part.events).sort((a, b) => a.minute - b.minute),
		incidents: used.flatMap((part) => part.incidents).sort((a, b) => a.minute - b.minute)
	};
}
function userRecord(s) {
	let w = 0, d = 0, l = 0;
	for (const m of s.history) {
		const outcome = userMatchOutcome(m);
		if (outcome === "win") w++;
		else if (outcome === "draw") d++;
		else l++;
	}
	return {
		w,
		d,
		l
	};
}
function scoreTotals(m) {
	return m.home ? {
		gf: m.score.homeGoals,
		ga: m.score.awayGoals
	} : {
		gf: m.score.awayGoals,
		ga: m.score.homeGoals
	};
}
function requiredSeasonTrophies(s) {
	return s.mode === "champions" ? 1 : 4;
}
function seasonEliminationStage(label) {
	return displayStagePart(label.split("·").map((p) => p.trim()).filter(Boolean)[1] ?? "").replace(/\s+—\s+(ida|volta|1st leg|2nd leg|vuelta)$/i, "").replace(/\s+·\s+\d+ª rodada$/i, "").trim();
}
function seasonCompetitionSummaries(s) {
	const continentalLeaguePhase = seasonCompetitionsFor(s.league).continental.format === "leaguePhase";
	const keys = [
		"league",
		"domesticCup",
		"continental",
		"worldCup"
	];
	const finalLabel = (key) => key === "league" ? "" : key === "worldCup" ? "Copa do Mundo · FINAL" : `${seasonCompetitionsFor(s.league)[key].label} · FINAL`;
	const tablePosition = (() => {
		const row = s.table[s.userIndex];
		if (!row || row.w + row.d + row.l === 0) return void 0;
		return sortTable(s.table, s.league).findIndex((r) => r.team === s.userIndex) + 1;
	})();
	const continentalPosition = (() => {
		const row = s.seasonTables?.continental?.[s.userIndex];
		if (!row || row.w + row.d + row.l === 0) return void 0;
		return seasonCompetitionTable(s, "continental").findIndex((r) => r.team === s.userIndex) + 1;
	})();
	return keys.map((key) => {
		const matches = s.history.filter((m) => seasonFixtureCompetition(m.label, s.league) === key);
		let w = 0, d = 0, l = 0, gf = 0, ga = 0;
		for (const m of matches) {
			const totals = scoreTotals(m);
			gf += totals.gf;
			ga += totals.ga;
			const outcome = userMatchOutcome(m);
			if (outcome === "win") w++;
			else if (outcome === "draw") d++;
			else l++;
		}
		const final = key === "league" ? void 0 : matches.find((m) => m.label === finalLabel(key));
		const position = key === "league" ? tablePosition : key === "continental" && continentalLeaguePhase ? continentalPosition : void 0;
		const eliminated = !!s.seasonEliminated?.[key];
		const eliminatedStage = eliminated ? seasonEliminationStage(matches.at(-1)?.label ?? "") : "";
		const eliminatedStatus = eliminatedStage ? L(`Eliminado · ${eliminatedStage}`, `Eliminated · ${eliminatedStage}`, `Eliminado · ${eliminatedStage}`) : L("Eliminado", "Eliminated", "Eliminado");
		const declined = key === "worldCup" && s.worldCupDeclined;
		const continentalLeaguePhaseDone = key === "continental" && continentalLeaguePhase ? (s.seasonTables?.continental?.[s.userIndex]?.w ?? 0) + (s.seasonTables?.continental?.[s.userIndex]?.d ?? 0) + (s.seasonTables?.continental?.[s.userIndex]?.l ?? 0) >= 8 : false;
		const trophy = key === "league" ? matches.length >= (seasonCalendarFor(s.league).leagueTeams - 1) * 2 && position === 1 : !!final && userMatchOutcome(final) === "win";
		const status = trophy ? L("Campeão", "Champion", "Campeón") : declined ? L("Recusada", "Declined", "Rechazada") : !!final && !trophy ? L("Vice", "Runner-up", "Subcampeón") : eliminated ? eliminatedStatus : key === "league" ? position ? L(`${position}º lugar`, `${position}${position === 1 ? "st" : position === 2 ? "nd" : position === 3 ? "rd" : "th"} place`, `${position}º puesto`) : L("Em disputa", "In progress", "En disputa") : key === "continental" && continentalLeaguePhase && continentalLeaguePhaseDone && !final ? position && position <= 8 ? L("Top 8 da fase de liga", "Top 8 in the league phase", "Top 8 de la fase de liga") : position && position <= 24 ? L("Play-off da Champions", "Champions play-off", "Play-off de Champions") : L("Eliminado na fase de liga", "Eliminated in the league phase", "Eliminado en la fase de liga") : final ? L("Vice", "Runner-up", "Subcampeón") : matches.length > 0 ? L("Em disputa", "In progress", "En disputa") : L("A jogar", "To play", "Por jugar");
		return {
			key,
			name: seasonCompetitionName(s.league, key),
			played: matches.length,
			w,
			d,
			l,
			gf,
			ga,
			trophy,
			status,
			position
		};
	});
}
function seasonTrophyCount(s) {
	return seasonCompetitionSummaries(s).filter((c) => c.trophy).length;
}
function playLeagueRound(s, rng) {
	const fixtures = s.fixtures[s.round];
	let userMatch = null;
	for (const f of fixtures) {
		const hasUser = f.home === s.userIndex || f.away === s.userIndex;
		const baseScore = simMatch(s.teams[f.home], s.teams[f.away], rng, hasUser);
		const penalty = simulateUserMatchPenalties(s, f.home, f.away, baseScore, rng);
		const special = mergeSpecialMatches(baseScore, penalty, simulateUserMatchOwnGoals(s, f.home, f.away, penalty?.score ?? baseScore, rng, void 0, specialBlockedMinutes(penalty)));
		const score = special?.score ?? baseScore;
		applyResult(s.table, f.home, f.away, score);
		updateForm(s, f.home, f.away, score);
		const homeGoals = recordGoals(s, f.home, baseScore.homeGoals, rng);
		const awayGoals = recordGoals(s, f.away, baseScore.awayGoals, rng);
		if (hasUser) {
			const home = f.home === s.userIndex;
			userMatch = buildUserMatch(home ? f.away : f.home, home, score, roundLabel(s.round + 1), home ? homeGoals : awayGoals, home ? awayGoals : homeGoals, rng, special);
			s.history.push(userMatch);
			settleUserForm(s, userMatch);
			maybeArrestBruno(s, userMatch, rng);
		}
	}
	s.round++;
	if (s.round >= s.fixtures.length) finishLeague(s);
	return userMatch;
}
function playSeasonRound(s, rng) {
	const f = s.seasonSchedule[s.round];
	enterSeasonWorldCupPlayerForm(s, f.label);
	const neutral = neutralVenueForSeasonFixture(s, f);
	let userMatch = null;
	for (const roundFixture of f.roundFixtures ?? [f]) {
		const hasUser = roundFixture.home === s.userIndex || roundFixture.away === s.userIndex;
		const baseScore = simMatch(fixtureTeam(s, roundFixture.home, f.label), fixtureTeam(s, roundFixture.away, f.label), rng, hasUser, neutral);
		const penalty = simulateUserMatchPenalties(s, roundFixture.home, roundFixture.away, baseScore, rng, f.label);
		const special = mergeSpecialMatches(baseScore, penalty, simulateUserMatchOwnGoals(s, roundFixture.home, roundFixture.away, penalty?.score ?? baseScore, rng, f.label, specialBlockedMinutes(penalty)));
		const score = special?.score ?? baseScore;
		applyFixtureTables(s, f, roundFixture.home, roundFixture.away, score);
		updateForm(s, roundFixture.home, roundFixture.away, score, f.label);
		const homeGoals = recordGoals(s, roundFixture.home, baseScore.homeGoals, rng, fixtureXI(s, roundFixture.home, f.label));
		const awayGoals = recordGoals(s, roundFixture.away, baseScore.awayGoals, rng, fixtureXI(s, roundFixture.away, f.label));
		if (hasUser) {
			const home = roundFixture.home === s.userIndex;
			userMatch = buildUserMatch(home ? roundFixture.away : roundFixture.home, home, score, f.label, home ? homeGoals : awayGoals, home ? awayGoals : homeGoals, rng, special);
		}
	}
	if (!userMatch) throw new Error(`season round without user fixture: ${f.label}`);
	s.history.push(userMatch);
	settleUserForm(s, userMatch, f.label);
	if (!isSeasonWorldCupFixture(s, f.label)) maybeArrestBruno(s, userMatch, rng);
	applySeasonPhaseOutcome(s, f, userMatch, rng);
	s.round++;
	restoreClubPlayerFormAfterWorldCup(s);
	if (s.round >= s.seasonSchedule.length) if (s.mode === "champions") finishChampionsLeaguePhase(s, rng);
	else finishSeasonMode(s);
	return userMatch;
}
function finishSeasonMode(s) {
	s.phase = seasonTrophyCount(s) >= requiredSeasonTrophies(s) ? "champion" : "failed";
}
function finishLeague(s) {
	const sorted = sortTable(s.table, s.league);
	if (s.mode === "roundRobin") {
		s.phase = sorted[0].team === s.userIndex ? "champion" : "failed";
		return;
	}
	if (s.regularPhase) {
		finishRegularPhase(s, s.regularPhase);
		return;
	}
	const seedOrder = sorted.slice(0, 8).map((r) => r.team);
	if (!seedOrder.includes(s.userIndex)) {
		s.phase = "failed";
		return;
	}
	s.phase = "playoffs";
	s.playoffs = {
		stage: "quarterfinals",
		leg: 1,
		seedOrder,
		ties: [
			{
				a: seedOrder[0],
				b: seedOrder[7]
			},
			{
				a: seedOrder[1],
				b: seedOrder[6]
			},
			{
				a: seedOrder[2],
				b: seedOrder[5]
			},
			{
				a: seedOrder[3],
				b: seedOrder[4]
			}
		]
	};
}
function regularPhaseSeeds(s, format) {
	return regularPhaseSeedOrder(zoneStandings(s), format.qualifiersPerZone, (rows) => sortTable(rows, s.league));
}
function regularPhaseSeedOrder(tables, qualifiersPerZone, sort) {
	const places = qualifiersPerZone;
	const zoneOrder = [];
	for (let place = 0; place < places; place++) {
		const mirrored = places - 1 - place;
		zoneOrder.push(mirrored < place ? zoneOrder[mirrored] : sort(tables.map((table) => table[place])).map((row) => tables.findIndex((table) => table[place] === row)));
	}
	return zoneOrder.flatMap((zonesOfPlace, place) => zonesOfPlace.map((zone) => tables[zone][place].team));
}
function finishRegularPhase(s, format) {
	const seedOrder = regularPhaseSeeds(s, format);
	if (!seedOrder.includes(s.userIndex)) {
		s.phase = "failed";
		return;
	}
	s.phase = "playoffs";
	s.playoffs = {
		stage: regularPhaseShape(format).entryStage,
		leg: 1,
		seedOrder,
		ties: pairBySeed(seedOrder)
	};
}
var groupRoundLabel = (n) => L(`Grupos · ${n}ª rodada`, `Group Stage · Matchday ${n}`, `Grupos · Jornada ${n}`);
function playGroupRound(s, rng) {
	const gs = s.groups;
	const neutral = neutralVenueForCompetition(s.mode, s.league);
	let userMatch = null;
	for (const grp of gs.groups) for (const f of gs.fixtures[gs.round]) {
		const home = grp.teams[f.home];
		const away = grp.teams[f.away];
		const hasUser = home === s.userIndex || away === s.userIndex;
		const baseScore = simMatch(s.teams[home], s.teams[away], rng, hasUser, neutral);
		const penalty = simulateUserMatchPenalties(s, home, away, baseScore, rng);
		const special = mergeSpecialMatches(baseScore, penalty, simulateUserMatchOwnGoals(s, home, away, penalty?.score ?? baseScore, rng, void 0, specialBlockedMinutes(penalty)));
		const score = special?.score ?? baseScore;
		applyResult(grp.table, f.home, f.away, score);
		updateForm(s, home, away, score);
		const homeGoals = recordGoals(s, home, baseScore.homeGoals, rng);
		const awayGoals = recordGoals(s, away, baseScore.awayGoals, rng);
		if (hasUser) {
			const isHome = home === s.userIndex;
			userMatch = buildUserMatch(isHome ? away : home, isHome, score, groupRoundLabel(gs.round + 1), isHome ? homeGoals : awayGoals, isHome ? awayGoals : homeGoals, rng, special);
			s.history.push(userMatch);
			settleUserForm(s, userMatch);
			maybeArrestBruno(s, userMatch, rng);
		}
	}
	gs.round++;
	if (gs.round >= gs.fixtures.length) finishGroups(s, rng);
	return userMatch;
}
function finishEuroGroups(s) {
	const gs = s.groups;
	const rankedGroups = {};
	const thirds = [];
	for (const [groupIndex, grp] of gs.groups.entries()) {
		const groupId = EURO_GROUP_IDS[groupIndex];
		if (!groupId) throw new Error(`Euro group index out of range: ${groupIndex}`);
		const sorted = sortTable(grp.table);
		const winner = grp.teams[sorted[0].team];
		const runnerUp = grp.teams[sorted[1].team];
		const third = grp.teams[sorted[2].team];
		rankedGroups[groupId] = {
			winner,
			runnerUp,
			third
		};
		thirds.push({
			groupId,
			team: third,
			row: sorted[2],
			stableOrder: groupIndex * s.teams.length + third
		});
	}
	thirds.sort((a, b) => compareEuroThirdPlaceRows({
		...a.row,
		stableOrder: a.stableOrder
	}, {
		...b.row,
		stableOrder: b.stableOrder
	}));
	const pairs = euroRoundOf16Pairings(rankedGroups, thirds.slice(0, 4).map(({ groupId }) => groupId));
	const qualifiers = pairs.flatMap(([a, b]) => [a, b]);
	if (qualifiers.length !== 16 || new Set(qualifiers).size !== 16) throw new Error(`Euro round of 16 requires 16 unique teams (received ${new Set(qualifiers).size})`);
	if (!qualifiers.includes(s.userIndex)) {
		s.phase = "failed";
		return;
	}
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	s.phase = "playoffs";
	s.playoffs = {
		stage: "round16",
		leg: 1,
		seedOrder,
		entrants: {},
		bracketLock: "round16",
		ties: pairs.map(([a, b]) => ({
			a,
			b
		}))
	};
}
function sudamericanaRound16Ties(groupWinners, playoffWinners) {
	const n = groupWinners.length;
	if (n !== playoffWinners.length) throw new Error(`Sudamericana round of 16 requires ${n} play-off winners (received ${playoffWinners.length})`);
	return groupWinners.map((winner, k) => ({
		a: winner,
		b: playoffWinners[(k + n / 2) % n]
	}));
}
function finishSudamericanaGroups(s, rng) {
	const gs = s.groups;
	const ranked = gs.groups.map((grp) => sortTable(grp.table).map((row) => grp.teams[row.team]));
	const n = ranked.length;
	const userRank = ranked[gs.userGroup].indexOf(s.userIndex);
	if (userRank < 0 || userRank > 2) {
		s.phase = "failed";
		return;
	}
	const groupWinners = ranked.map((rows) => rows[0]);
	const playoffTies = ranked.map((rows, k) => ({
		a: rows[1],
		b: ranked[(k + 1) % n][2]
	}));
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	s.phase = "playoffs";
	if (userRank === 0) {
		const playoffWinners = playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng));
		s.playoffs = {
			stage: "round16",
			leg: 1,
			seedOrder,
			entrants: { round16: groupWinners },
			bracketLock: "round16",
			ties: sudamericanaRound16Ties(groupWinners, playoffWinners),
			rounds: [{
				stage: "playoff",
				ties: playoffTies.map((t) => ({ ...t }))
			}]
		};
		return;
	}
	s.playoffs = {
		stage: "playoff",
		leg: 1,
		seedOrder,
		entrants: { round16: groupWinners },
		bracketLock: "round16",
		ties: playoffTies
	};
}
function finishGroups(s, rng) {
	const gs = s.groups;
	if (s.mode === "euro") {
		finishEuroGroups(s);
		return;
	}
	if (s.mode === "sudamericana") {
		finishSudamericanaGroups(s, rng);
		return;
	}
	const lib = s.mode === "libertadores";
	const pairedGroups = s.mode === "copaamerica" || s.mode === "clubworldcup";
	const topTwoOnly = lib || pairedGroups;
	const qualifiers = [];
	const thirds = [];
	for (const grp of gs.groups) {
		const sorted = sortTable(grp.table);
		qualifiers.push(grp.teams[sorted[0].team], grp.teams[sorted[1].team]);
		if (!topTwoOnly) thirds.push({
			team: grp.teams[sorted[2].team],
			row: sorted[2]
		});
	}
	if (!topTwoOnly) {
		thirds.sort((x, y) => y.row.pts - x.row.pts || y.row.gf - y.row.ga - (x.row.gf - x.row.ga) || y.row.gf - x.row.gf);
		for (let i = 0; i < 8; i++) qualifiers.push(thirds[i].team);
	}
	if (!qualifiers.includes(s.userIndex)) {
		s.phase = "failed";
		return;
	}
	const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall);
	const stage = s.mode === "copaamerica" ? "quarterfinals" : topTwoOnly ? "round16" : "wcround32";
	s.phase = "playoffs";
	s.playoffs = {
		stage,
		leg: 1,
		seedOrder,
		entrants: {},
		bracketLock: stage,
		ties: pairedGroups ? Array.from({ length: qualifiers.length / 4 }, (_, i) => {
			const [a1, a2, b1, b2] = qualifiers.slice(i * 4, i * 4 + 4);
			return [{
				a: a1,
				b: b2
			}, {
				a: b1,
				b: a2
			}];
		}).flat() : buildFixedBracket(s, qualifiers, rng)
	};
}
var stageLabel = (stage) => stage === "phase1" ? L("1ª fase", "Round 1", "Fase 1") : stage === "phase2" ? L("2ª fase", "Round 2", "Fase 2") : stage === "phase3" ? L("3ª fase", "Round 3", "Fase 3") : stage === "phase4" ? L("4ª fase", "Round 4", "Fase 4") : stage === "phase5" ? L("5ª fase", "Round 5", "Fase 5") : stage === "championsplayoff" ? L("Champions · play-off", "Champions · play-off", "Champions · play-off") : stage === "playoff" ? L("Repescagem", "Knockout play-off", "Repechaje") : stage === "faround1" ? L("1ª fase", "First Round", "1ª ronda") : stage === "faround2" ? L("2ª fase", "Second Round", "2ª ronda") : stage === "faround3" ? L("3ª fase", "Third Round", "3ª ronda") : stage === "faround4" ? L("4ª fase", "Fourth Round", "4ª ronda") : stage === "faround5" ? L("5ª fase", "Fifth Round", "5ª ronda") : stage === "wcround32" ? L("16 avos", "Round of 32", "16avos") : stage === "round16" ? L("Oitavas", "Round of 16", "Octavos") : stage === "quarterfinals" ? L("Quartas", "Quarterfinal", "Cuartos") : stage === "semifinals" ? L("Semifinal", "Semifinal", "Semifinal") : L("FINAL", "FINAL", "FINAL");
var legLabel = (leg) => leg === 1 ? L("ida", "1st leg", "ida") : L("volta", "2nd leg", "vuelta");
var tieLabel = (stage, leg, single) => single ? stageLabel(stage) : `${stageLabel(stage)} — ${legLabel(leg)}`;
function runShootoutWithXI(aTeam, bTeam, aXI, bXI, rng) {
	const aT = weightedPenaltyOrder(aXI, rng), bT = weightedPenaltyOrder(bXI, rng);
	if (aT.length === 0 || bT.length === 0) throw new Error("shootout requires at least one taker per team");
	const pConv = (p) => Math.max(.55, Math.min(.92, .7 + (p.overall - 75) * .006));
	const kicks = [];
	let ag = 0, bg = 0, ai = 0, bi = 0;
	const decided = () => {
		const aRemaining = Math.max(0, 5 - ai);
		const bRemaining = Math.max(0, 5 - bi);
		return ag > bg + bRemaining || bg > ag + aRemaining;
	};
	const take = (side, list, i) => {
		const t = list[i % list.length];
		const scored = rng() < pConv(t);
		kicks.push({
			side,
			taker: t.name,
			scored
		});
		return scored;
	};
	for (let r = 0; r < 5; r++) {
		if (take("a", aT, ai++)) ag++;
		if (decided()) break;
		if (take("b", bT, bi++)) bg++;
		if (decided()) break;
	}
	for (let round = 0; round < 30 && ag === bg; round++) {
		if (take("a", aT, ai++)) ag++;
		if (take("b", bT, bi++)) bg++;
	}
	if (ag === bg) {
		const aWins = aT.reduce((sum, taker) => sum + pConv(taker), 0) >= bT.reduce((sum, taker) => sum + pConv(taker), 0);
		const aTaker = aT[ai++ % aT.length];
		const bTaker = bT[bi++ % bT.length];
		kicks.push({
			side: "a",
			taker: aTaker.name,
			scored: aWins
		});
		kicks.push({
			side: "b",
			taker: bTaker.name,
			scored: !aWins
		});
		if (aWins) ag++;
		else bg++;
	}
	return {
		winner: ag > bg ? aTeam : bTeam,
		a: ag,
		b: bg,
		kicks
	};
}
function runShootout(s, tie, rng) {
	return runShootoutWithXI(tie.a, tie.b, s.xiByTeam[tie.a], s.xiByTeam[tie.b], rng);
}
function decideTwoLegScores(g1, g2, aTeam, bTeam, aXI, bXI, rng, mode, neutral = false) {
	const baseA = g1.awayGoals + g2.homeGoals;
	const baseB = g1.homeGoals + g2.awayGoals;
	if (baseA > baseB) return {
		winner: "a",
		aggregate: {
			a: baseA,
			b: baseB
		}
	};
	if (baseB > baseA) return {
		winner: "b",
		aggregate: {
			a: baseA,
			b: baseB
		}
	};
	if (mode === "champions") {
		const etScore = simExtraTime(aTeam, bTeam, rng, neutral);
		const et = {
			a: etScore.homeGoals,
			b: etScore.awayGoals
		};
		const aggregate = {
			a: baseA + et.a,
			b: baseB + et.b
		};
		if (aggregate.a > aggregate.b) return {
			winner: "a",
			aggregate,
			et,
			aet: true
		};
		if (aggregate.b > aggregate.a) return {
			winner: "b",
			aggregate,
			et,
			aet: true
		};
		const pens = runShootoutWithXI(0, 1, aXI, bXI, rng);
		return {
			winner: pens.winner === 0 ? "a" : "b",
			aggregate,
			et,
			decidedByPens: true,
			pens: {
				a: pens.a,
				b: pens.b
			},
			shootout: pens.kicks
		};
	}
	if (mode === "copadobrasil" || mode === "libertadores" || mode === "sudamericana") {
		const pens = runShootoutWithXI(0, 1, aXI, bXI, rng);
		return {
			winner: pens.winner === 0 ? "a" : "b",
			aggregate: {
				a: baseA,
				b: baseB
			},
			decidedByPens: true,
			pens: {
				a: pens.a,
				b: pens.b
			},
			shootout: pens.kicks
		};
	}
	return {
		winner: "a",
		aggregate: {
			a: baseA,
			b: baseB
		},
		decidedByCampaign: true
	};
}
function settleOnPens(s, tie, rng) {
	const r = runShootout(s, tie, rng);
	tie.winner = r.winner;
	tie.decidedByPens = true;
	tie.pens = {
		a: r.a,
		b: r.b
	};
	tie.shootout = r.kicks;
}
function fromUser(s, tie, a, b) {
	return tie.a === s.userIndex ? {
		us: a,
		them: b
	} : {
		us: b,
		them: a
	};
}
function userPens(s, tie) {
	if (!tie.pens) return void 0;
	return {
		won: tie.winner === s.userIndex,
		...fromUser(s, tie, tie.pens.a, tie.pens.b)
	};
}
function userEt(s, tie) {
	if (!tie.et) return void 0;
	return fromUser(s, tie, tie.et.a, tie.et.b);
}
function userAggregate(s, tie) {
	if (!tie.g1 || !tie.g2) return void 0;
	return fromUser(s, tie, tie.g1.awayGoals + tie.g2.homeGoals + (tie.et?.a ?? 0), tie.g1.homeGoals + tie.g2.awayGoals + (tie.et?.b ?? 0));
}
function userShootout(s, tie) {
	if (!tie.shootout) return void 0;
	const me = s.userIndex === tie.a ? "a" : "b";
	return tie.shootout.map((k) => ({
		side: k.side === me ? "us" : "them",
		taker: k.taker,
		scored: k.scored
	}));
}
function foldExtraTime(s, m, tie, opponent, rng, label) {
	if (!tie.et) return;
	const { us, them } = userEt(s, tie);
	const ours = recordGoals(s, s.userIndex, us, rng, label ? fixtureXI(s, s.userIndex, label) : void 0);
	const theirs = recordGoals(s, opponent, them, rng, label ? fixtureXI(s, opponent, label) : void 0);
	const etMinute = () => 91 + Math.floor(rng() * 30);
	for (let i = 0; i < ours.scorers.length; i++) m.events.push({
		minute: etMinute(),
		team: "user",
		scorer: ours.scorers[i],
		assist: ours.assists[i] ?? void 0
	});
	for (let i = 0; i < theirs.scorers.length; i++) m.events.push({
		minute: etMinute(),
		team: "opp",
		scorer: theirs.scorers[i],
		assist: theirs.assists[i] ?? void 0
	});
	m.events.sort((a, b) => a.minute - b.minute);
	m.scorers = [...m.scorers, ...ours.scorers];
	m.oppScorers = [...m.oppScorers, ...theirs.scorers];
	const gu = m.events.filter((e) => e.team === "user").length;
	const go = m.events.length - gu;
	m.score = m.home ? {
		homeGoals: gu,
		awayGoals: go
	} : {
		homeGoals: go,
		awayGoals: gu
	};
}
function decideTwoLeg(s, tie, rng, mode = s.mode) {
	const decision = decideTwoLegScores(tie.g1, tie.g2, s.teams[tie.a], s.teams[tie.b], s.xiByTeam[tie.a], s.xiByTeam[tie.b], rng, mode);
	tie.winner = decision.winner === "a" ? tie.a : tie.b;
	tie.decidedByCampaign = decision.decidedByCampaign;
	tie.decidedByPens = decision.decidedByPens;
	tie.pens = decision.pens;
	tie.shootout = decision.shootout;
	tie.et = decision.et;
	tie.aet = decision.aet;
}
function decideSingle(s, tie, rng, mode = s.mode, neutral = false, seedHosts = false) {
	const { a: aGoals, b: bGoals } = singleLegGoals(tie, seedHosts);
	if (aGoals > bGoals) {
		tie.winner = tie.a;
		return;
	}
	if (bGoals > aGoals) {
		tie.winner = tie.b;
		return;
	}
	if (singleFixtureNeedsExtraTime(mode)) {
		const et = seedHosts ? simExtraTime(s.teams[tie.a], s.teams[tie.b], rng, neutral) : simExtraTime(s.teams[tie.b], s.teams[tie.a], rng, neutral);
		tie.et = seedHosts ? {
			a: et.homeGoals,
			b: et.awayGoals
		} : {
			a: et.awayGoals,
			b: et.homeGoals
		};
		if (tie.et.a > tie.et.b) {
			tie.winner = tie.a;
			tie.aet = true;
			return;
		}
		if (tie.et.b > tie.et.a) {
			tie.winner = tie.b;
			tie.aet = true;
			return;
		}
	}
	settleOnPens(s, tie, rng);
}
var roundLabel = (n) => L(`Rodada ${n}`, `Round ${n}`, `Jornada ${n}`);
function playoffLegSides(tie, single, leg, seedHosts) {
	return (single ? !seedHosts : leg === 1) ? [tie.b, tie.a] : [tie.a, tie.b];
}
function playPlayoffLeg(s, rng) {
	const po = s.playoffs;
	const single = singleLegStage(po.stage, s.mode, s.regularPhase);
	const seedHosts = seedHostsSingleLeg(s.mode, s.regularPhase);
	const neutral = neutralVenueForPlayoffStage(s, po.stage);
	let userMatch = null;
	for (const tie of po.ties) {
		if (tie.winner !== void 0) continue;
		const [home, away] = playoffLegSides(tie, single, po.leg, seedHosts);
		const hasUser = home === s.userIndex || away === s.userIndex;
		const baseScore = simMatch(s.teams[home], s.teams[away], rng, hasUser, neutral);
		const penalty = simulateUserMatchPenalties(s, home, away, baseScore, rng);
		const special = mergeSpecialMatches(baseScore, penalty, simulateUserMatchOwnGoals(s, home, away, penalty?.score ?? baseScore, rng, void 0, specialBlockedMinutes(penalty)));
		const score = special?.score ?? baseScore;
		updateForm(s, home, away, score);
		const homeGoals = recordGoals(s, home, baseScore.homeGoals, rng);
		const awayGoals = recordGoals(s, away, baseScore.awayGoals, rng);
		if (single || po.leg === 1) tie.g1 = score;
		else tie.g2 = score;
		if (single) decideSingle(s, tie, rng, s.mode, neutral, seedHosts);
		else if (po.leg === 2) decideTwoLeg(s, tie, rng);
		if (hasUser) {
			const isHome = home === s.userIndex;
			userMatch = buildUserMatch(isHome ? away : home, isHome, score, tieLabel(po.stage, po.leg, single), isHome ? homeGoals : awayGoals, isHome ? awayGoals : homeGoals, rng, special);
			userMatch.et = userEt(s, tie);
			foldExtraTime(s, userMatch, tie, userMatch.opponent, rng);
			userMatch.pens = userPens(s, tie);
			userMatch.shootout = userShootout(s, tie);
			if (!single && po.leg === 2) userMatch.aggregate = userAggregate(s, tie);
			if (single || po.leg === 2) userMatch.tieOutcome = tie.winner === s.userIndex ? po.stage === "final" ? "champion" : "advanced" : "eliminated";
			s.history.push(userMatch);
			settleUserForm(s, userMatch);
			maybeArrestBruno(s, userMatch, rng);
		}
	}
	if (!single && po.leg === 1) {
		po.leg = 2;
		return userMatch;
	}
	advanceBracket(s, rng);
	return userMatch;
}
function advanceBracket(s, rng) {
	const po = s.playoffs;
	(po.rounds ??= []).push({
		stage: po.stage,
		ties: po.ties.map((t) => ({ ...t }))
	});
	const winners = po.ties.map((t) => t.winner);
	if (!winners.includes(s.userIndex)) {
		s.phase = "eliminated";
		return;
	}
	if (po.stage === "final") {
		s.phase = "champion";
		return;
	}
	const next = NEXT_STAGE[po.stage];
	const fresh = po.entrants?.[next] ?? [];
	po.stage = next;
	po.leg = 1;
	if (!po.entrants) po.ties = pairBySeed([...winners].sort((x, y) => po.seedOrder.indexOf(x) - po.seedOrder.indexOf(y)));
	else if (next === po.bracketLock) po.ties = s.mode === "champions" ? championsRound16Ties(po.seedOrder, winners, rng) : s.mode === "sudamericana" ? sudamericanaRound16Ties(fresh, winners) : buildFixedBracket(s, [...winners, ...fresh], rng);
	else if (po.bracketLock && STAGE_ORDER[next] > STAGE_ORDER[po.bracketLock]) po.ties = adjacentPairs(s, winners);
	else po.ties = pairPhase(s, fresh, winners);
}
//#endregion
//#region src/engine/dailyReplay.ts
var DAY_MS = 24 * 36e5;
var ROLLOVER_MS = 3 * 36e5;
var MissingReplayPool = class extends Error {
	constructor(key) {
		super(`pool-data:${key}`);
	}
};
function replayPoolKey(league, isCup) {
	return `${league}:${isCup ? "cup" : "base"}`;
}
function draftPoolForConfig(cfg, pools) {
	if (cfg.weekendPool) return combineWeekendPools(weekendPoolRequirementsFor(cfg.weekendPoolKind).map(({ league, isCup }) => pools.pool(league, isCup)));
	if (cfg.mode === "champions" || cfg.league === "champions") return pools.pool("champions", false);
	if (cfg.mode === "season") return pools.pool(seasonCalendarFor(cfg.league).league, false);
	return pools.pool(cfg.league, isCupMode(cfg.mode));
}
function xiFromDraft(draft) {
	return draft.picks.map((pick, index) => ({
		pos: draft.formation.slots[index].pos,
		name: pick.name,
		overall: pick.overall
	}));
}
function spreadPick(pool, need) {
	if (need <= 0) return [];
	if (pool.length <= need) return [...pool];
	return Array.from({ length: need }, (_, index) => pool[Math.round(index * (pool.length - 1) / (need - 1))]);
}
function pickProgressive(pool, rng, potOrder) {
	const pots = splitPots(pool).map((pot) => shuffle(pot, rng));
	const used = /* @__PURE__ */ new Set();
	const picked = [];
	const take = (pot) => {
		for (let index = Math.min(3, Math.max(0, pot)); index >= 0; index--) while (pots[index]?.length) {
			const squad = pots[index].shift();
			if (used.has(squad.id)) continue;
			used.add(squad.id);
			return squad;
		}
		for (let index = 0; index < pots.length; index++) while (pots[index]?.length) {
			const squad = pots[index].shift();
			if (used.has(squad.id)) continue;
			used.add(squad.id);
			return squad;
		}
	};
	for (const pot of potOrder) {
		const squad = take(pot);
		if (squad) picked.push(squad);
	}
	return picked;
}
function seasonContinentalPool(cfg, pools) {
	const continental = seasonCalendarCompetitionsFor(cfg.league).continental;
	const pool = pools.pool(continental.league, false);
	const titleType = continental.seasonTitleType;
	return titleType === void 0 ? pool : pool.filter((squad) => squad.league === continental.league || squad.titleType === titleType);
}
function seasonWorldCupPool(rng, pools) {
	return pickProgressive(pools.pool("wc2026", false), rng, [
		0,
		1,
		1,
		1,
		2,
		2,
		3,
		3
	]);
}
function seasonOpponent(squad, competition, catalogRevision) {
	const opponent = squadOpponent(squad, catalogRevision);
	opponent.team.seasonCompetition = competition;
	return opponent;
}
function buildSeasonOpponents(cfg, rng, pools, catalogRevision) {
	const calendar = seasonCalendarFor(cfg.league);
	const leaguePool = pools.pool(calendar.league, false);
	const cupPool = pools.pool(calendar.league, true);
	const continentalPool = seasonContinentalPool(cfg, pools);
	const league = spreadPick(shuffle(leaguePool, rng), calendar.leagueTeams - 1).map((squad) => seasonOpponent(squad, "league", catalogRevision));
	const domesticCup = pickProgressive(cupPool, rng, [...calendar.domesticCupPotOrder]).map((squad) => seasonOpponent(squad, "domesticCup", catalogRevision));
	const continental = pickProgressive(continentalPool, rng, [...calendar.continentalPotOrder]).map((squad) => seasonOpponent(squad, "continental", catalogRevision));
	const worldCup = seasonWorldCupPool(rng, pools).map((squad) => seasonOpponent(squad, "worldCup", catalogRevision));
	return [
		...league,
		...domesticCup,
		...continental,
		...worldCup
	];
}
function buildUserTeam(cfg, xi) {
	const formation = FORMATIONS.find((item) => item.id === cfg.formationId);
	return {
		id: "user",
		name: cfg.teamName,
		shortName: "VOC",
		colors: {
			primary: "#19713a",
			secondary: "#f0b313"
		},
		ratings: ratingsFromXI(xi),
		mods: combineMods(STYLE_MODS[cfg.style], formationMods(formation)),
		form: 0,
		isUser: true,
		cupEdge: cfg.stars ? void 0 : cfg.mode === "copadobrasil" ? 13 : cfg.mode === "facup" ? 6 : cfg.mode === "worldcup" ? cfg.league === "wc2026" ? 3 : void 0 : void 0,
		rivalEdge: rivalEdgeFor(cfg.league, cfg.stars, cfg.catalogRevision, cfg.engineVersion)
	};
}
function teamsForConfig(cfg) {
	return teamsFor(cfg.league, cfg.mode);
}
function hashString(input) {
	let hash = 2166136261;
	for (let index = 0; index < input.length; index++) {
		hash ^= input.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash >>> 0;
}
function avalanche(seed) {
	let hash = seed >>> 0;
	hash ^= hash >>> 15;
	hash = Math.imul(hash, 739982445);
	hash ^= hash >>> 12;
	hash = Math.imul(hash, 695872825);
	hash ^= hash >>> 15;
	return hash >>> 0;
}
function traceSeedKey(trace, draftOps) {
	return JSON.stringify({
		v: trace.v,
		f: trace.f,
		s: trace.s,
		a: trace.a ?? 1,
		...trace.u ? { u: trace.u } : {},
		d: draftOps
	});
}
function opsWithFinalSlots(ops) {
	const kept = [];
	const signingAt = /* @__PURE__ */ new Map();
	for (const operation of ops) {
		if (operation[0] !== "s") {
			if (operation[0] === "p") signingAt.set(operation[2], kept.length);
			kept.push(operation);
			continue;
		}
		const [, from, to] = operation;
		const moved = signingAt.get(from);
		const other = signingAt.get(to);
		signingAt.delete(from);
		signingAt.delete(to);
		if (moved !== void 0) signingAt.set(to, moved);
		if (other !== void 0) signingAt.set(from, other);
	}
	for (const [slot, index] of signingAt) {
		const signing = kept[index];
		if (signing[0] === "p") kept[index] = [
			"p",
			signing[1],
			slot
		];
	}
	return kept;
}
function opsWithCanonicalSlots(ops, formationId) {
	const slots = FORMATIONS.find((item) => item.id === formationId)?.slots ?? [];
	const taken = /* @__PURE__ */ new Set();
	return opsWithFinalSlots(ops).map((operation) => {
		if (operation[0] !== "p") return operation;
		const pos = slots[operation[2]]?.pos;
		const slot = slots.findIndex((candidate, index) => candidate.pos === pos && !taken.has(index));
		if (slot < 0) return operation;
		taken.add(slot);
		return [
			"p",
			operation[1],
			slot
		];
	});
}
/**
* What the seed of the matches reads of a trace. Neither a move of a signed player (`['s', from, to]`)
* nor the choice between two slots of one position changes the team, so neither may buy another
* campaign: a player counts in the position he ends the draft in.
*/
function dailyTraceSeedKey(trace) {
	return traceSeedKey(trace, opsWithCanonicalSlots(trace.d, trace.f));
}
function lineupInSigningOrder(xi, ops) {
	const signedAt = new Map(opsWithFinalSlots(ops).flatMap((operation, index) => operation[0] === "p" ? [[operation[2], index]] : []));
	return orderWithinPositions(xi, (_, slot) => signedAt.get(slot) ?? ops.length);
}
function endsInSigningOrder(ops, formationId) {
	return JSON.stringify(opsWithFinalSlots(ops)) === JSON.stringify(opsWithCanonicalSlots(ops, formationId));
}
/** The line-up the World Cup matches of a Daily season play with, by the rule of the club's XI. */
function dailyWorldCupLineup(xi, trace) {
	return Array.isArray(trace.w) ? lineupInSigningOrder(xi, trace.w) : xi;
}
/**
* The key of the builds up to 841decc0, which read the slot each player was signed into. Only the
* verifier uses it, with the XI in the order of its slots, as those builds played it. It can go once no
* such build is in use and no run started on one can still arrive.
*/
function dailyTraceEntrySlotSeedKey(trace) {
	return traceSeedKey(trace, trace.d.filter((operation) => operation[0] !== "s"));
}
function newMatchRng() {
	return mulberry32(randomSeed());
}
function dailyMatchSeed(cfg, seedKey) {
	return avalanche((cfg.seed ?? 0) ^ hashString(seedKey) ^ 14336);
}
/** The campaign of a run as a build up to 841decc0 plays it. */
function entrySlotLiveRng(cfg, trace) {
	return mulberry32(dailyMatchSeed(cfg, dailyTraceEntrySlotSeedKey(trace)));
}
function dailyLiveRng(cfg, trace) {
	if (cfg.daily && trace && cfg.seed !== void 0) return mulberry32(dailyMatchSeed(cfg, dailyTraceSeedKey(trace)));
	return newMatchRng();
}
function drawRngForConfig(cfg, currentRng) {
	return cfg.seed !== void 0 ? mulberry32(dailyDrawSeed(cfg.seed)) : currentRng ?? newMatchRng();
}
function bundesligaHistoryStarsField(pots, need) {
	const strong = [...pots[3], ...pots[2]];
	const clubs = /* @__PURE__ */ new Set();
	const first = [];
	const rest = [];
	for (const squad of strong) if (clubs.has(squad.club)) rest.push(squad);
	else {
		clubs.add(squad.club);
		first.push(squad);
	}
	return [...first, ...rest].slice(0, need);
}
function buildSeasonFromConfig(cfg, team, draftedXI, drawRng, dailyTrace, pools) {
	const xi = cfg.daily && dailyTrace && !cfg.manager ? lineupInSigningOrder(draftedXI, dailyTrace.d) : draftedXI;
	const catalogRevision = usesPositionCatalog(cfg.catalogRevision, pools.engineVersion ?? cfg.engineVersion) ? cfg.catalogRevision : void 0;
	const need = teamsForConfig(cfg) - 1;
	const isCdB = cfg.mode === "copadobrasil";
	const isFACup = cfg.mode === "facup";
	const isWC = cfg.mode === "worldcup";
	const isEuro = cfg.mode === "euro";
	const isLib = cfg.mode === "libertadores" || cfg.mode === "sudamericana";
	const isChampions = cfg.mode === "champions";
	if (cfg.mode === "season") {
		const opponents = buildSeasonOpponents(cfg, drawRng, pools, catalogRevision);
		return {
			season: createSeason(cfg.mode, cfg.league, team, xi, opponents, drawRng),
			liveRng: cfg.seed !== void 0 ? dailyLiveRng(cfg, dailyTrace) : void 0
		};
	}
	const pots = splitPots(draftPoolForConfig(cfg, pools)).map((pot) => shuffle(pot, drawRng));
	const cupElite = 24;
	let chosen = [];
	const starsField = cfg.stars && !(cfg.mode === "knockout2002" && leagueProfile(cfg.league).regularPhase !== void 0 && pots[3].length + pots[2].length < need);
	if (isWC || isEuro || isLib || isChampions) chosen = spreadPick([
		...pots[3],
		...pots[2],
		...pots[1],
		...pots[0]
	], need);
	else if (starsField && cfg.league === "bundesliga" && usesBundesligaHistoryCatalog(catalogRevision, pools.engineVersion ?? cfg.engineVersion)) chosen = bundesligaHistoryStarsField(pots, need);
	else if (starsField) {
		chosen = pots[3].slice(0, need);
		if (chosen.length < need) chosen = [...chosen, ...pots[2].slice(0, need - chosen.length)];
	} else if (isFACup) {
		const giants = pots[3].slice(0, 48);
		chosen = [...[
			...pots[0],
			...pots[1],
			...pots[2]
		].slice(0, need - giants.length), ...giants];
	} else if (isCdB) {
		const elite = pots[3].slice(0, cupElite);
		const earlyNeed = need - elite.length;
		const strong = Math.round(earlyNeed * .23);
		const mid = Math.round(earlyNeed * .36);
		chosen = [...[
			...pots[0].slice(0, earlyNeed - strong - mid),
			...pots[1].slice(0, mid),
			...pots[2].slice(0, strong)
		], ...elite];
	} else {
		const weights = [
			1,
			2,
			4,
			5
		];
		const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
		const wanted = weights.map((weight) => Math.round(need * weight / totalWeight));
		for (let potIndex = 0; potIndex < 4; potIndex++) for (let index = 0; index < wanted[potIndex] && pots[potIndex].length; index++) chosen.push(pots[potIndex].shift());
		for (let potIndex = 3; potIndex >= 0 && chosen.length < need; potIndex--) while (pots[potIndex].length && chosen.length < need) chosen.push(pots[potIndex].shift());
	}
	const opponents = chosen.slice(0, need).map((squad) => squadOpponent(squad, catalogRevision));
	return {
		season: createSeason(cfg.mode, cfg.league, team, xi, opponents, drawRng),
		liveRng: cfg.seed !== void 0 ? dailyLiveRng(cfg, dailyTrace) : void 0
	};
}
function startWorldCupDraftFromConfig(cfg, currentRng, pools) {
	const formation = FORMATIONS.find((item) => item.id === cfg.formationId);
	const { total, adGated } = rerollBudget(cfg.encyclopedia, !!cfg.paid);
	return startDraft(pools.pool("wc2026", false), formation, currentRng ?? newMatchRng(), total, cfg.stars, potPicksFor("worldcup"), adGated, pools.engineVersion ?? cfg.engineVersion, cfg.catalogRevision);
}
function dailyChallengeDateIso(dayIndex) {
	return (/* @__PURE__ */ new Date(dayIndex * DAY_MS + ROLLOVER_MS)).toISOString().slice(0, 10);
}
function isDailyGroup(value) {
	return [
		"br",
		"en",
		"wc",
		"lib",
		"ch",
		"euro",
		"season",
		"sbr",
		"sen"
	].includes(value);
}
function validateDailyChallengeIdentity(row, authoritative) {
	if (!isDailyGroup(row.pool) || !Number.isSafeInteger(row.daily_number) || row.daily_number < 1) return false;
	const dayIndex = challengeDayFromNumber(row.daily_number);
	const isExtraSlot = row.challenge_key === `${row.challenge_date}:${row.pool}:x`;
	const expected = authoritative ?? (isExtraSlot ? dailyExtraChallengeFor(dayIndex) : dailyChallengeFor(row.pool, dayIndex));
	return expected !== null && dailyChallengeDateIso(dayIndex) === row.challenge_date && expected.group === row.pool && expected.league === row.league && expected.mode === row.mode;
}
function normalizeTrace(value) {
	if (!value || typeof value !== "object") return null;
	const row = value;
	const ops = sanitizeDraftTraceOps(row.d);
	if (row.v !== 1 || typeof row.f !== "string" || typeof row.s !== "string" || !ops) return null;
	const trace = {
		v: 1,
		f: row.f,
		s: row.s,
		d: ops
	};
	if (Number.isInteger(row.a) && Number(row.a) > 0) trace.a = Number(row.a);
	if (row.e === 1 || row.e === true) trace.e = 1;
	else if (row.e !== void 0) return null;
	if (row.u === "A" || row.u === "B") trace.u = row.u;
	else if (row.u !== void 0) return null;
	if (row.q !== void 0) return null;
	if (row.w === "decline") trace.w = "decline";
	else if (row.w !== void 0) {
		const worldCupOps = sanitizeDraftTraceOps(row.w);
		if (!worldCupOps) return null;
		trace.w = worldCupOps;
	}
	return trace;
}
function needsMemberRerolls(draft, encyclopedia) {
	return draft.rerollsTotal - draft.rerolls > rerollBudget(encyclopedia, false).total;
}
function duelSideFromDraftOps(ops) {
	const firstPick = ops.find((operation) => operation[0] === "p");
	if (!firstPick || firstPick[0] !== "p") return void 0;
	if (firstPick[1] === 0) return "A";
	if (firstPick[1] === 1) return "B";
}
function applyDailyDraftTraceOps(draft, ops, label) {
	let state = draft;
	let noEffectRerolls = 0;
	if (ops.length > 80) return {
		ok: false,
		reason: `${label}:too-many-ops`
	};
	for (const operation of ops) {
		if (operation[0] === "r") {
			if (isDraftDone(state)) return {
				ok: false,
				reason: `${label}:reroll-after-complete`
			};
			if (state.dailyDuel && !state.dailyDuel.selected) return {
				ok: false,
				reason: `${label}:reroll-before-duel`
			};
			if (state.rerolls <= 0) return {
				ok: false,
				reason: `${label}:reroll-budget`
			};
			const rerolled = reroll(state);
			if (rerolled === state && ++noEffectRerolls > 4) return {
				ok: false,
				reason: `${label}:no-effect-rerolls`
			};
			state = rerolled;
			continue;
		}
		if (operation[0] === "s") {
			const moved = swapDraftSlots(state, operation[1], operation[2]);
			if (moved === state) return {
				ok: false,
				reason: `${label}:illegal-swap`
			};
			state = moved;
			continue;
		}
		if (isDraftDone(state)) return {
			ok: false,
			reason: `${label}:pick-after-complete`
		};
		const player = state.current.players[operation[1]];
		if (!player) return {
			ok: false,
			reason: `${label}:player-index`
		};
		const slotIndex = operation[2];
		if (!eligibleSlotsFor(player, state).includes(slotIndex)) return {
			ok: false,
			reason: `${label}:illegal-pick`
		};
		state = pickPlayer(state, player, slotIndex);
	}
	if (!isDraftDone(state)) return {
		ok: false,
		reason: `${label}:incomplete`
	};
	return {
		ok: true,
		draft: state
	};
}
function scoreForReplayMatch(match) {
	return match.home ? [match.score.homeGoals, match.score.awayGoals] : [match.score.awayGoals, match.score.homeGoals];
}
function terminalSeason(season) {
	return season.phase === "champion" || season.phase === "eliminated" || season.phase === "failed";
}
function groupReplayMode(season) {
	return season.mode === "worldcup" || season.mode === "euro" || season.mode === "libertadores" || season.mode === "sudamericana";
}
function seasonReplayMode(season) {
	return season.mode === "season" || season.mode === "champions";
}
function needsReplayWorldCupDraft(season) {
	const fixture = season.mode === "season" && season.phase === "league" ? season.seasonSchedule?.[season.round] : void 0;
	return !!fixture && seasonFixtureCompetition(fixture.label, season.league) === "worldCup" && !season.worldCupDraftDone;
}
var MEMBERSHIP_UNCONFIRMED = {
	ok: false,
	reason: "membership-unconfirmed",
	indeterminate: true
};
function applyReplayWorldCupChoice(cfg, season, rng, trace, pools, paidEntitled, callUpAsDrafted) {
	if (trace.w === "decline") {
		declineSeasonWorldCup(season);
		return { ok: true };
	}
	if (!Array.isArray(trace.w)) return {
		ok: false,
		reason: "worldcup-trace-missing",
		indeterminate: true
	};
	const applied = applyDailyDraftTraceOps(startWorldCupDraftFromConfig(cfg, rng, pools), trace.w, "worldCup");
	if (!applied.ok) return applied;
	if (!paidEntitled && needsMemberRerolls(applied.draft, cfg.encyclopedia)) return MEMBERSHIP_UNCONFIRMED;
	const draftedXI = xiFromDraft(applied.draft);
	const xi = callUpAsDrafted ? draftedXI : dailyWorldCupLineup(draftedXI, trace);
	season.worldCupXI = xi;
	season.worldCupTeam = {
		...season.teams[season.userIndex],
		name: cfg.teamName,
		shortName: season.teams[season.userIndex].shortName,
		colors: {
			primary: "#009c3b",
			secondary: "#ffdf00"
		},
		ratings: ratingsFromXI(xi),
		mods: combineMods(STYLE_MODS[cfg.style], formationMods(applied.draft.formation))
	};
	season.worldCupDraftDone = true;
	return { ok: true };
}
function scoreFromSeason(season) {
	const record = userRecord(season);
	const goals = season.history.reduce((totals, match) => {
		const [forGoals, againstGoals] = scoreForReplayMatch(match);
		return {
			for: totals.for + forGoals,
			against: totals.against + againstGoals
		};
	}, {
		for: 0,
		against: 0
	});
	const table = sortTable(season.table);
	const userTableRow = season.table[season.userIndex];
	const finalPosition = !!userTableRow && userTableRow.w + userTableRow.d + userTableRow.l > 0 ? table.findIndex((row) => row.team === season.userIndex) + 1 : null;
	const trophies = season.mode === "season" ? seasonTrophyCount(season) : 0;
	const wonTitle = season.mode === "season" ? season.phase === "champion" || trophies > 0 : season.phase === "champion";
	return {
		points: record.w * 3 + record.d,
		wins: record.w,
		draws: record.d,
		losses: record.l,
		goalDifference: goals.for - goals.against,
		finalPosition,
		wonTitle,
		isPerfect: wonTitle && record.l === 0 && record.d === 0
	};
}
function sameReplayScore(row, score) {
	if (row.points !== score.points) return "points";
	if (row.wins !== score.wins) return "wins";
	if (row.draws !== score.draws) return "draws";
	if (row.losses !== score.losses) return "losses";
	if (row.goalDifference !== score.goalDifference) return "goal_difference";
	if (row.finalPosition !== score.finalPosition) return "final_position";
	if (row.wonTitle !== score.wonTitle) return "won_title";
	if (row.isPerfect !== score.isPerfect) return "is_perfect";
	return null;
}
function olderCampaigns(trace) {
	const sameClub = dailyTraceEntrySlotSeedKey(trace) === dailyTraceSeedKey(trace) && endsInSigningOrder(trace.d, trace.f);
	const sameCallUp = !Array.isArray(trace.w) || endsInSigningOrder(trace.w, trace.f);
	if (sameClub && sameCallUp) return [];
	const older = {
		entrySlots: true,
		callUpAsDrafted: true
	};
	return sameClub || sameCallUp ? [older] : [older, {
		entrySlots: true,
		callUpAsDrafted: false
	}];
}
function replayDailyChallengeScore(row, trace, pools, paidEntitled, authoritative, { entrySlots, callUpAsDrafted }) {
	const dayIndex = challengeDayFromNumber(row.daily_number);
	const isExtraSlot = row.challenge_key === `${row.challenge_date}:${row.pool}:x`;
	const expected = authoritative ?? (isExtraSlot ? dailyExtraChallengeFor(dayIndex) : dailyChallengeFor(row.pool, dayIndex));
	if (!expected) return {
		ok: false,
		reason: "challenge-slot"
	};
	const isDailyDuel = isExtraSlot || dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX;
	if (dailyChallengeDateIso(dayIndex) !== row.challenge_date) return {
		ok: false,
		reason: "challenge-date"
	};
	if (isDailyDuel && row.pool !== expected.group) return {
		ok: false,
		reason: "challenge-pool"
	};
	if (expected.league !== row.league || expected.mode !== row.mode) return {
		ok: false,
		reason: "challenge-config"
	};
	if (trace.f !== expected.formationId || trace.s !== expected.style) return {
		ok: false,
		reason: "trace-config"
	};
	if (expected.encyclopedia !== null && trace.e === 1 !== expected.encyclopedia) return {
		ok: false,
		reason: "encyclopedia-config"
	};
	const cfg = {
		league: expected.league,
		mode: expected.mode,
		formationId: expected.formationId,
		style: expected.style,
		teamName: "Replay",
		encyclopedia: trace.e === 1,
		manager: false,
		stars: expected.stars,
		paid: true,
		seed: expected.seed,
		daily: expected.number,
		dailyAttempt: trace.a,
		...isExtraSlot ? { dailySlot: "x" } : {}
	};
	const formation = FORMATIONS.find((item) => item.id === cfg.formationId);
	if (!formation) return {
		ok: false,
		reason: "formation"
	};
	const pool = draftPoolForConfig(cfg, pools);
	const rerolls = rerollBudget(cfg.encyclopedia, true).total;
	const applied = applyDailyDraftTraceOps(isDailyDuel ? startDailyDuelDraft(pool, formation, mulberry32(expected.seed), isExtraSlot ? resolveDailyExtraDuel(dayIndex, pool) : resolveDailyDuel(dayIndex, pool), rerolls, expected.stars, potPicksFor(cfg.mode), 0, pools.engineVersion) : startDraft(pool, formation, mulberry32(expected.seed), rerolls, expected.stars, potPicksFor(cfg.mode), 0, pools.engineVersion), trace.d, "draft");
	if (!applied.ok) return applied;
	if (!paidEntitled && needsMemberRerolls(applied.draft, cfg.encyclopedia)) return MEMBERSHIP_UNCONFIRMED;
	const xi = xiFromDraft(applied.draft);
	const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, drawRngForConfig(cfg), entrySlots ? null : trace, pools);
	const matchRng = entrySlots ? entrySlotLiveRng(cfg, trace) : dailyLiveRng(cfg, trace);
	let guard = 0;
	while (!terminalSeason(season) && guard++ < 240) {
		if (needsReplayWorldCupDraft(season)) {
			const callup = applyReplayWorldCupChoice(cfg, season, matchRng, trace, pools, paidEntitled, callUpAsDrafted);
			if (!callup.ok) return callup;
			continue;
		}
		if (season.phase === "league") {
			if (seasonReplayMode(season)) playSeasonRound(season, matchRng);
			else if (groupReplayMode(season)) playGroupRound(season, matchRng);
			else playLeagueRound(season, matchRng);
			continue;
		}
		if (season.phase === "playoffs") {
			playPlayoffLeg(season, matchRng);
			continue;
		}
		break;
	}
	if (!terminalSeason(season)) return {
		ok: false,
		reason: "replay-guard",
		indeterminate: true
	};
	if (season.mode === "season" && season.phase === "champion" && seasonTrophyCount(season) < requiredSeasonTrophies(season)) return {
		ok: false,
		reason: "season-trophy-count",
		indeterminate: true
	};
	return {
		ok: true,
		score: scoreFromSeason(season)
	};
}
async function verifyDailyChallengeReplay$1(row, rawTrace, options, pools) {
	if (!isDailyGroup(row.pool)) return {
		status: "mismatch",
		reason: "pool"
	};
	const trace = normalizeTrace(rawTrace);
	if (!trace) return {
		status: "indeterminate",
		reason: "trace-shape"
	};
	const dayIndex = challengeDayFromNumber(row.daily_number);
	if (row.challenge_key === `${row.challenge_date}:${row.pool}:x` || dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX) {
		if (!trace.u) return {
			status: "mismatch",
			reason: "duel-choice-missing"
		};
		if (row.duelSide !== trace.u) return {
			status: "mismatch",
			reason: "duel-choice-row"
		};
		if (duelSideFromDraftOps(trace.d) !== trace.u) return {
			status: "mismatch",
			reason: "duel-choice"
		};
	} else if (trace.u) return {
		status: "mismatch",
		reason: "duel-choice-not-allowed"
	};
	else if (row.duelSide != null) return {
		status: "mismatch",
		reason: "duel-choice-row-not-allowed"
	};
	if (trace.e === 1 && row.daily_number < 25) return {
		status: "mismatch",
		reason: "encyclopedia-not-allowed"
	};
	if ((trace.a ?? 1) > 2) return {
		status: "mismatch",
		reason: "attempt-budget"
	};
	if ((trace.a ?? 1) > 1 && !options.paidEntitled) return {
		status: "indeterminate",
		reason: "membership-unconfirmed"
	};
	const verification = verifyCampaign(row, trace, options, pools, {
		entrySlots: false,
		callUpAsDrafted: false
	});
	if (verification.status === "match") return verification;
	const older = olderCampaigns(trace).map((rules) => verifyCampaign(row, trace, options, pools, rules));
	return older.find(({ status }) => status === "match") ?? older.find(({ status }) => status === "indeterminate") ?? verification;
}
function verifyCampaign(row, trace, options, pools, rules) {
	try {
		const replay = replayDailyChallengeScore(row, trace, pools, options.paidEntitled, options.authoritativeChallenge, rules);
		if (!replay.ok) return replay.indeterminate ? {
			status: "indeterminate",
			reason: replay.reason
		} : {
			status: "mismatch",
			reason: replay.reason
		};
		const mismatch = sameReplayScore(row, replay.score);
		if (mismatch) return {
			status: "mismatch",
			reason: `score:${mismatch}`,
			score: replay.score
		};
		return {
			status: "match",
			score: replay.score
		};
	} catch (error) {
		if (error instanceof MissingReplayPool) return {
			status: "indeterminate",
			reason: error.message
		};
		return {
			status: "indeterminate",
			reason: `exception:${error instanceof Error ? error.message : String(error)}`
		};
	}
}
//#endregion
//#region src/engine/engineFingerprint.generated.ts
var ENGINE_FINGERPRINT = "300ace44011153a592a226857fb05fa4dfab1e713b5bd835dc91473a5843e68e";
//#endregion
//#region src/engine/engineCompatibility.ts
var MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS = [
	"4b540e7aca360a0adfd549b6ff59c32ba83424c073504afc81457d65665536ce",
	"79eaaf184c7b3614cec20b74f3e0f61578338ecdb262fc5efa55d68dd4234699",
	"a7e4d6afb9d592c2167092f0a82c5a0c1437f3c3a9df4edaab4ccac867acd4a2",
	"689cafa007d8a738eda66dd0878833dbf445388a7e7a286cfc5d114c91975ee5",
	"313c29bac89d42b09fe3d082d0d91945e38b68a7e29245001ace9bb23449bbf6",
	"eddb3eaa831e9e9d14483a5d897108731f9c8a68c3cf0ef3160f88b0b940f4ba",
	"769f763a664d99ef37636c518af89a45f97fd06f15ffa288c9814cbac59e8b05",
	"cab6f8a28803da5e626373a01d26a9fb996e823359c3ba189462399e26cffee4",
	"c91092c90140a4f2f5fba48c272145b3a0d80c621398fcc4b317a0eda97f7735",
	"25853c442243de91e28e5796fe27a5ee969053f7b7d5f3e9f2f8e32067b44fc8",
	"4de0a79979027f4676c8bbc7991285042767c8580af616850b936034c8acdbe0",
	"eda4860a8db4953c8b1ac4e8ec8c06d7e4b1c56d550d6a6486038ba4668d2889",
	"37559ceaac5d2de813642b071b6f0c3546446bd9a2834946c2c954fce1f1c9c3",
	"ec7bf5dba25d29743472b8ecff2e575e19cd72c4455e04e20f8dce69e2c540cb",
	"1ea98622d4de8d521d6cc6f198763a4609dbab1c8037330c73eb958ff3aec4a3",
	"fb31fed7b3f1e28152ba67d45f12d532516ac8d3d5897dc0bd32710ab0fcf597",
	"ac97336dd2d7c26d3725f537a84966e9dd477d35ba908511b81cd2e1d1cf96d5",
	"339b33ab03b624f6437b37e7cb394a7ccb4f3d98a1f7434f8d9a7376da3b7c20",
	"357ff84a65b0bf6f944f65410134ae7a83d2f3178a26727a710944e0e8811077",
	"6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd",
	"841decc0a2138936265dff25c6c500d4adabe643c06c5b874de7cb8e251ac7a9",
	"913e1feca8b227e73be730c21ab57ce2af47505e619e1c9e0333ba9846c0aaf9",
	"095bcaa1626b49973558e94375ba593c78c9fb1c528ccc57c49e64fb8928615b"
];
function multiplayerRolloutFingerprintCompatible(fingerprint) {
	return typeof fingerprint === "string" && MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS.some((candidate) => candidate === fingerprint);
}
//#endregion
//#region src/fifa2026.ts
var FIFA_2026_THIRD_TARGETS = [
	"A",
	"B",
	"D",
	"E",
	"G",
	"I",
	"K",
	"L"
];
var FIFA_2026_ROUND_OF_32_SLOTS = [
	{
		homeRank: 2,
		homeGroup: "A",
		awayRank: 2,
		awayGroup: "B"
	},
	{
		homeRank: 1,
		homeGroup: "E",
		awayThirdTarget: "E"
	},
	{
		homeRank: 1,
		homeGroup: "F",
		awayRank: 2,
		awayGroup: "C"
	},
	{
		homeRank: 1,
		homeGroup: "C",
		awayRank: 2,
		awayGroup: "F"
	},
	{
		homeRank: 1,
		homeGroup: "I",
		awayThirdTarget: "I"
	},
	{
		homeRank: 2,
		homeGroup: "E",
		awayRank: 2,
		awayGroup: "I"
	},
	{
		homeRank: 1,
		homeGroup: "A",
		awayThirdTarget: "A"
	},
	{
		homeRank: 1,
		homeGroup: "L",
		awayThirdTarget: "L"
	},
	{
		homeRank: 1,
		homeGroup: "D",
		awayThirdTarget: "D"
	},
	{
		homeRank: 1,
		homeGroup: "G",
		awayThirdTarget: "G"
	},
	{
		homeRank: 2,
		homeGroup: "K",
		awayRank: 2,
		awayGroup: "L"
	},
	{
		homeRank: 1,
		homeGroup: "H",
		awayRank: 2,
		awayGroup: "J"
	},
	{
		homeRank: 1,
		homeGroup: "B",
		awayThirdTarget: "B"
	},
	{
		homeRank: 1,
		homeGroup: "J",
		awayRank: 2,
		awayGroup: "H"
	},
	{
		homeRank: 1,
		homeGroup: "K",
		awayThirdTarget: "K"
	},
	{
		homeRank: 2,
		homeGroup: "D",
		awayRank: 2,
		awayGroup: "G"
	}
];
var FIFA_2026_KNOCKOUT_WINNER_ORDER = {
	32: [
		0,
		2,
		1,
		4,
		3,
		5,
		6,
		7,
		10,
		11,
		8,
		9,
		13,
		15,
		12,
		14
	],
	16: [
		0,
		1,
		4,
		5,
		2,
		3,
		6,
		7
	]
};
var FIFA_2026_THIRD_PLACE_ROWS = `
EFGHIJKL:EJIFHGLK
DFGHIJKL:HGIDJFLK
DEGHIJKL:EJIDHGLK
DEFHIJKL:EJIDHFLK
DEFGIJKL:EGIDJFLK
DEFGHJKL:EGJDHFLK
DEFGHIKL:EGIDHFLK
DEFGHIJL:EGJDHFLI
DEFGHIJK:EGJDHFIK
CFGHIJKL:HGICJFLK
CEGHIJKL:EJICHGLK
CEFHIJKL:EJICHFLK
CEFGIJKL:EGICJFLK
CEFGHJKL:EGJCHFLK
CEFGHIKL:EGICHFLK
CEFGHIJL:EGJCHFLI
CEFGHIJK:EGJCHFIK
CDGHIJKL:HGICJDLK
CDFHIJKL:CJIDHFLK
CDFGIJKL:CGIDJFLK
CDFGHJKL:CGJDHFLK
CDFGHIKL:CGIDHFLK
CDFGHIJL:CGJDHFLI
CDFGHIJK:CGJDHFIK
CDEHIJKL:EJICHDLK
CDEGIJKL:EGICJDLK
CDEGHJKL:EGJCHDLK
CDEGHIKL:EGICHDLK
CDEGHIJL:EGJCHDLI
CDEGHIJK:EGJCHDIK
CDEFIJKL:CJEDIFLK
CDEFHJKL:CJEDHFLK
CDEFHIKL:CEIDHFLK
CDEFHIJL:CJEDHFLI
CDEFHIJK:CJEDHFIK
CDEFGJKL:CGEDJFLK
CDEFGIKL:CGEDIFLK
CDEFGIJL:CGEDJFLI
CDEFGIJK:CGEDJFIK
CDEFGHKL:CGEDHFLK
CDEFGHJL:CGJDHFLE
CDEFGHJK:CGJDHFEK
CDEFGHIL:CGEDHFLI
CDEFGHIK:CGEDHFIK
CDEFGHIJ:CGJDHFEI
BFGHIJKL:HJBFIGLK
BEGHIJKL:EJIBHGLK
BEFHIJKL:EJBFIHLK
BEFGIJKL:EJBFIGLK
BEFGHJKL:EJBFHGLK
BEFGHIKL:EGBFIHLK
BEFGHIJL:EJBFHGLI
BEFGHIJK:EJBFHGIK
BDGHIJKL:HJBDIGLK
BDFHIJKL:HJBDIFLK
BDFGIJKL:IGBDJFLK
BDFGHJKL:HGBDJFLK
BDFGHIKL:HGBDIFLK
BDFGHIJL:HGBDJFLI
BDFGHIJK:HGBDJFIK
BDEHIJKL:EJBDIHLK
BDEGIJKL:EJBDIGLK
BDEGHJKL:EJBDHGLK
BDEGHIKL:EGBDIHLK
BDEGHIJL:EJBDHGLI
BDEGHIJK:EJBDHGIK
BDEFIJKL:EJBDIFLK
BDEFHJKL:EJBDHFLK
BDEFHIKL:EIBDHFLK
BDEFHIJL:EJBDHFLI
BDEFHIJK:EJBDHFIK
BDEFGJKL:EGBDJFLK
BDEFGIKL:EGBDIFLK
BDEFGIJL:EGBDJFLI
BDEFGIJK:EGBDJFIK
BDEFGHKL:EGBDHFLK
BDEFGHJL:HGBDJFLE
BDEFGHJK:HGBDJFEK
BDEFGHIL:EGBDHFLI
BDEFGHIK:EGBDHFIK
BDEFGHIJ:HGBDJFEI
BCGHIJKL:HJBCIGLK
BCFHIJKL:HJBCIFLK
BCFGIJKL:IGBCJFLK
BCFGHJKL:HGBCJFLK
BCFGHIKL:HGBCIFLK
BCFGHIJL:HGBCJFLI
BCFGHIJK:HGBCJFIK
BCEHIJKL:EJBCIHLK
BCEGIJKL:EJBCIGLK
BCEGHJKL:EJBCHGLK
BCEGHIKL:EGBCIHLK
BCEGHIJL:EJBCHGLI
BCEGHIJK:EJBCHGIK
BCEFIJKL:EJBCIFLK
BCEFHJKL:EJBCHFLK
BCEFHIKL:EIBCHFLK
BCEFHIJL:EJBCHFLI
BCEFHIJK:EJBCHFIK
BCEFGJKL:EGBCJFLK
BCEFGIKL:EGBCIFLK
BCEFGIJL:EGBCJFLI
BCEFGIJK:EGBCJFIK
BCEFGHKL:EGBCHFLK
BCEFGHJL:HGBCJFLE
BCEFGHJK:HGBCJFEK
BCEFGHIL:EGBCHFLI
BCEFGHIK:EGBCHFIK
BCEFGHIJ:HGBCJFEI
BCDHIJKL:HJBCIDLK
BCDGIJKL:IGBCJDLK
BCDGHJKL:HGBCJDLK
BCDGHIKL:HGBCIDLK
BCDGHIJL:HGBCJDLI
BCDGHIJK:HGBCJDIK
BCDFIJKL:CJBDIFLK
BCDFHJKL:CJBDHFLK
BCDFHIKL:CIBDHFLK
BCDFHIJL:CJBDHFLI
BCDFHIJK:CJBDHFIK
BCDFGJKL:CGBDJFLK
BCDFGIKL:CGBDIFLK
BCDFGIJL:CGBDJFLI
BCDFGIJK:CGBDJFIK
BCDFGHKL:CGBDHFLK
BCDFGHJL:CGBDHFLJ
BCDFGHJK:HGBCJFDK
BCDFGHIL:CGBDHFLI
BCDFGHIK:CGBDHFIK
BCDFGHIJ:HGBCJFDI
BCDEIJKL:EJBCIDLK
BCDEHJKL:EJBCHDLK
BCDEHIKL:EIBCHDLK
BCDEHIJL:EJBCHDLI
BCDEHIJK:EJBCHDIK
BCDEGJKL:EGBCJDLK
BCDEGIKL:EGBCIDLK
BCDEGIJL:EGBCJDLI
BCDEGIJK:EGBCJDIK
BCDEGHKL:EGBCHDLK
BCDEGHJL:HGBCJDLE
BCDEGHJK:HGBCJDEK
BCDEGHIL:EGBCHDLI
BCDEGHIK:EGBCHDIK
BCDEGHIJ:HGBCJDEI
BCDEFJKL:CJBDEFLK
BCDEFIKL:CEBDIFLK
BCDEFIJL:CJBDEFLI
BCDEFIJK:CJBDEFIK
BCDEFHKL:CEBDHFLK
BCDEFHJL:CJBDHFLE
BCDEFHJK:CJBDHFEK
BCDEFHIL:CEBDHFLI
BCDEFHIK:CEBDHFIK
BCDEFHIJ:CJBDHFEI
BCDEFGKL:CGBDEFLK
BCDEFGJL:CGBDJFLE
BCDEFGJK:CGBDJFEK
BCDEFGIL:CGBDEFLI
BCDEFGIK:CGBDEFIK
BCDEFGIJ:CGBDJFEI
BCDEFGHL:CGBDHFLE
BCDEFGHK:CGBDHFEK
BCDEFGHJ:HGBCJFDE
BCDEFGHI:CGBDHFEI
AFGHIJKL:HJIFAGLK
AEGHIJKL:EJIAHGLK
AEFHIJKL:EJIFAHLK
AEFGIJKL:EJIFAGLK
AEFGHJKL:EGJFAHLK
AEFGHIKL:EGIFAHLK
AEFGHIJL:EGJFAHLI
AEFGHIJK:EGJFAHIK
ADGHIJKL:HJIDAGLK
ADFHIJKL:HJIDAFLK
ADFGIJKL:IGJDAFLK
ADFGHJKL:HGJDAFLK
ADFGHIKL:HGIDAFLK
ADFGHIJL:HGJDAFLI
ADFGHIJK:HGJDAFIK
ADEHIJKL:EJIDAHLK
ADEGIJKL:EJIDAGLK
ADEGHJKL:EGJDAHLK
ADEGHIKL:EGIDAHLK
ADEGHIJL:EGJDAHLI
ADEGHIJK:EGJDAHIK
ADEFIJKL:EJIDAFLK
ADEFHJKL:HJEDAFLK
ADEFHIKL:HEIDAFLK
ADEFHIJL:HJEDAFLI
ADEFHIJK:HJEDAFIK
ADEFGJKL:EGJDAFLK
ADEFGIKL:EGIDAFLK
ADEFGIJL:EGJDAFLI
ADEFGIJK:EGJDAFIK
ADEFGHKL:HGEDAFLK
ADEFGHJL:HGJDAFLE
ADEFGHJK:HGJDAFEK
ADEFGHIL:HGEDAFLI
ADEFGHIK:HGEDAFIK
ADEFGHIJ:HGJDAFEI
ACGHIJKL:HJICAGLK
ACFHIJKL:HJICAFLK
ACFGIJKL:IGJCAFLK
ACFGHJKL:HGJCAFLK
ACFGHIKL:HGICAFLK
ACFGHIJL:HGJCAFLI
ACFGHIJK:HGJCAFIK
ACEHIJKL:EJICAHLK
ACEGIJKL:EJICAGLK
ACEGHJKL:EGJCAHLK
ACEGHIKL:EGICAHLK
ACEGHIJL:EGJCAHLI
ACEGHIJK:EGJCAHIK
ACEFIJKL:EJICAFLK
ACEFHJKL:HJECAFLK
ACEFHIKL:HEICAFLK
ACEFHIJL:HJECAFLI
ACEFHIJK:HJECAFIK
ACEFGJKL:EGJCAFLK
ACEFGIKL:EGICAFLK
ACEFGIJL:EGJCAFLI
ACEFGIJK:EGJCAFIK
ACEFGHKL:HGECAFLK
ACEFGHJL:HGJCAFLE
ACEFGHJK:HGJCAFEK
ACEFGHIL:HGECAFLI
ACEFGHIK:HGECAFIK
ACEFGHIJ:HGJCAFEI
ACDHIJKL:HJICADLK
ACDGIJKL:IGJCADLK
ACDGHJKL:HGJCADLK
ACDGHIKL:HGICADLK
ACDGHIJL:HGJCADLI
ACDGHIJK:HGJCADIK
ACDFIJKL:CJIDAFLK
ACDFHJKL:HJFCADLK
ACDFHIKL:HFICADLK
ACDFHIJL:HJFCADLI
ACDFHIJK:HJFCADIK
ACDFGJKL:CGJDAFLK
ACDFGIKL:CGIDAFLK
ACDFGIJL:CGJDAFLI
ACDFGIJK:CGJDAFIK
ACDFGHKL:HGFCADLK
ACDFGHJL:CGJDAFLH
ACDFGHJK:HGJCAFDK
ACDFGHIL:HGFCADLI
ACDFGHIK:HGFCADIK
ACDFGHIJ:HGJCAFDI
ACDEIJKL:EJICADLK
ACDEHJKL:HJECADLK
ACDEHIKL:HEICADLK
ACDEHIJL:HJECADLI
ACDEHIJK:HJECADIK
ACDEGJKL:EGJCADLK
ACDEGIKL:EGICADLK
ACDEGIJL:EGJCADLI
ACDEGIJK:EGJCADIK
ACDEGHKL:HGECADLK
ACDEGHJL:HGJCADLE
ACDEGHJK:HGJCADEK
ACDEGHIL:HGECADLI
ACDEGHIK:HGECADIK
ACDEGHIJ:HGJCADEI
ACDEFJKL:CJEDAFLK
ACDEFIKL:CEIDAFLK
ACDEFIJL:CJEDAFLI
ACDEFIJK:CJEDAFIK
ACDEFHKL:HEFCADLK
ACDEFHJL:HJFCADLE
ACDEFHJK:HJECAFDK
ACDEFHIL:HEFCADLI
ACDEFHIK:HEFCADIK
ACDEFHIJ:HJECAFDI
ACDEFGKL:CGEDAFLK
ACDEFGJL:CGJDAFLE
ACDEFGJK:CGJDAFEK
ACDEFGIL:CGEDAFLI
ACDEFGIK:CGEDAFIK
ACDEFGIJ:CGJDAFEI
ACDEFGHL:HGFCADLE
ACDEFGHK:HGECAFDK
ACDEFGHJ:HGJCAFDE
ACDEFGHI:HGECAFDI
ABGHIJKL:HJBAIGLK
ABFHIJKL:HJBAIFLK
ABFGIJKL:IJBFAGLK
ABFGHJKL:HJBFAGLK
ABFGHIKL:HGBAIFLK
ABFGHIJL:HJBFAGLI
ABFGHIJK:HJBFAGIK
ABEHIJKL:EJBAIHLK
ABEGIJKL:EJBAIGLK
ABEGHJKL:EJBAHGLK
ABEGHIKL:EGBAIHLK
ABEGHIJL:EJBAHGLI
ABEGHIJK:EJBAHGIK
ABEFIJKL:EJBAIFLK
ABEFHJKL:EJBFAHLK
ABEFHIKL:EIBFAHLK
ABEFHIJL:EJBFAHLI
ABEFHIJK:EJBFAHIK
ABEFGJKL:EJBFAGLK
ABEFGIKL:EGBAIFLK
ABEFGIJL:EJBFAGLI
ABEFGIJK:EJBFAGIK
ABEFGHKL:EGBFAHLK
ABEFGHJL:HJBFAGLE
ABEFGHJK:HJBFAGEK
ABEFGHIL:EGBFAHLI
ABEFGHIK:EGBFAHIK
ABEFGHIJ:HJBFAGEI
ABDHIJKL:IJBDAHLK
ABDGIJKL:IJBDAGLK
ABDGHJKL:HJBDAGLK
ABDGHIKL:IGBDAHLK
ABDGHIJL:HJBDAGLI
ABDGHIJK:HJBDAGIK
ABDFIJKL:IJBDAFLK
ABDFHJKL:HJBDAFLK
ABDFHIKL:HIBDAFLK
ABDFHIJL:HJBDAFLI
ABDFHIJK:HJBDAFIK
ABDFGJKL:FJBDAGLK
ABDFGIKL:IGBDAFLK
ABDFGIJL:FJBDAGLI
ABDFGIJK:FJBDAGIK
ABDFGHKL:HGBDAFLK
ABDFGHJL:HGBDAFLJ
ABDFGHJK:HGBDAFJK
ABDFGHIL:HGBDAFLI
ABDFGHIK:HGBDAFIK
ABDFGHIJ:HGBDAFIJ
ABDEIJKL:EJBAIDLK
ABDEHJKL:EJBDAHLK
ABDEHIKL:EIBDAHLK
ABDEHIJL:EJBDAHLI
ABDEHIJK:EJBDAHIK
ABDEGJKL:EJBDAGLK
ABDEGIKL:EGBAIDLK
ABDEGIJL:EJBDAGLI
ABDEGIJK:EJBDAGIK
ABDEGHKL:EGBDAHLK
ABDEGHJL:HJBDAGLE
ABDEGHJK:HJBDAGEK
ABDEGHIL:EGBDAHLI
ABDEGHIK:EGBDAHIK
ABDEGHIJ:HJBDAGEI
ABDEFJKL:EJBDAFLK
ABDEFIKL:EIBDAFLK
ABDEFIJL:EJBDAFLI
ABDEFIJK:EJBDAFIK
ABDEFHKL:HEBDAFLK
ABDEFHJL:HJBDAFLE
ABDEFHJK:HJBDAFEK
ABDEFHIL:HEBDAFLI
ABDEFHIK:HEBDAFIK
ABDEFHIJ:HJBDAFEI
ABDEFGKL:EGBDAFLK
ABDEFGJL:EGBDAFLJ
ABDEFGJK:EGBDAFJK
ABDEFGIL:EGBDAFLI
ABDEFGIK:EGBDAFIK
ABDEFGIJ:EGBDAFIJ
ABDEFGHL:HGBDAFLE
ABDEFGHK:HGBDAFEK
ABDEFGHJ:HGBDAFEJ
ABDEFGHI:HGBDAFEI
ABCHIJKL:IJBCAHLK
ABCGIJKL:IJBCAGLK
ABCGHJKL:HJBCAGLK
ABCGHIKL:IGBCAHLK
ABCGHIJL:HJBCAGLI
ABCGHIJK:HJBCAGIK
ABCFIJKL:IJBCAFLK
ABCFHJKL:HJBCAFLK
ABCFHIKL:HIBCAFLK
ABCFHIJL:HJBCAFLI
ABCFHIJK:HJBCAFIK
ABCFGJKL:CJBFAGLK
ABCFGIKL:IGBCAFLK
ABCFGIJL:CJBFAGLI
ABCFGIJK:CJBFAGIK
ABCFGHKL:HGBCAFLK
ABCFGHJL:HGBCAFLJ
ABCFGHJK:HGBCAFJK
ABCFGHIL:HGBCAFLI
ABCFGHIK:HGBCAFIK
ABCFGHIJ:HGBCAFIJ
ABCEIJKL:EJBAICLK
ABCEHJKL:EJBCAHLK
ABCEHIKL:EIBCAHLK
ABCEHIJL:EJBCAHLI
ABCEHIJK:EJBCAHIK
ABCEGJKL:EJBCAGLK
ABCEGIKL:EGBAICLK
ABCEGIJL:EJBCAGLI
ABCEGIJK:EJBCAGIK
ABCEGHKL:EGBCAHLK
ABCEGHJL:HJBCAGLE
ABCEGHJK:HJBCAGEK
ABCEGHIL:EGBCAHLI
ABCEGHIK:EGBCAHIK
ABCEGHIJ:HJBCAGEI
ABCEFJKL:EJBCAFLK
ABCEFIKL:EIBCAFLK
ABCEFIJL:EJBCAFLI
ABCEFIJK:EJBCAFIK
ABCEFHKL:HEBCAFLK
ABCEFHJL:HJBCAFLE
ABCEFHJK:HJBCAFEK
ABCEFHIL:HEBCAFLI
ABCEFHIK:HEBCAFIK
ABCEFHIJ:HJBCAFEI
ABCEFGKL:EGBCAFLK
ABCEFGJL:EGBCAFLJ
ABCEFGJK:EGBCAFJK
ABCEFGIL:EGBCAFLI
ABCEFGIK:EGBCAFIK
ABCEFGIJ:EGBCAFIJ
ABCEFGHL:HGBCAFLE
ABCEFGHK:HGBCAFEK
ABCEFGHJ:HGBCAFEJ
ABCEFGHI:HGBCAFEI
ABCDIJKL:IJBCADLK
ABCDHJKL:HJBCADLK
ABCDHIKL:HIBCADLK
ABCDHIJL:HJBCADLI
ABCDHIJK:HJBCADIK
ABCDGJKL:CJBDAGLK
ABCDGIKL:IGBCADLK
ABCDGIJL:CJBDAGLI
ABCDGIJK:CJBDAGIK
ABCDGHKL:HGBCADLK
ABCDGHJL:HGBCADLJ
ABCDGHJK:HGBCADJK
ABCDGHIL:HGBCADLI
ABCDGHIK:HGBCADIK
ABCDGHIJ:HGBCADIJ
ABCDFJKL:CJBDAFLK
ABCDFIKL:CIBDAFLK
ABCDFIJL:CJBDAFLI
ABCDFIJK:CJBDAFIK
ABCDFHKL:HFBCADLK
ABCDFHJL:CJBDAFLH
ABCDFHJK:HJBCAFDK
ABCDFHIL:HFBCADLI
ABCDFHIK:HFBCADIK
ABCDFHIJ:HJBCAFDI
ABCDFGKL:CGBDAFLK
ABCDFGJL:CGBDAFLJ
ABCDFGJK:CGBDAFJK
ABCDFGIL:CGBDAFLI
ABCDFGIK:CGBDAFIK
ABCDFGIJ:CGBDAFIJ
ABCDFGHL:CGBDAFLH
ABCDFGHK:HGBCAFDK
ABCDFGHJ:HGBCAFDJ
ABCDFGHI:HGBCAFDI
ABCDEJKL:EJBCADLK
ABCDEIKL:EIBCADLK
ABCDEIJL:EJBCADLI
ABCDEIJK:EJBCADIK
ABCDEHKL:HEBCADLK
ABCDEHJL:HJBCADLE
ABCDEHJK:HJBCADEK
ABCDEHIL:HEBCADLI
ABCDEHIK:HEBCADIK
ABCDEHIJ:HJBCADEI
ABCDEGKL:EGBCADLK
ABCDEGJL:EGBCADLJ
ABCDEGJK:EGBCADJK
ABCDEGIL:EGBCADLI
ABCDEGIK:EGBCADIK
ABCDEGIJ:EGBCADIJ
ABCDEGHL:HGBCADLE
ABCDEGHK:HGBCADEK
ABCDEGHJ:HGBCADEJ
ABCDEGHI:HGBCADEI
ABCDEFKL:CEBDAFLK
ABCDEFJL:CJBDAFLE
ABCDEFJK:CJBDAFEK
ABCDEFIL:CEBDAFLI
ABCDEFIK:CEBDAFIK
ABCDEFIJ:CJBDAFEI
ABCDEFHL:HFBCADLE
ABCDEFHK:HEBCAFDK
ABCDEFHJ:HJBCAFDE
ABCDEFHI:HEBCAFDI
ABCDEFGL:CGBDAFLE
ABCDEFGK:CGBDAFEK
ABCDEFGJ:CGBDAFEJ
ABCDEFGI:CGBDAFEI
ABCDEFGH:HGBCAFDE
`.trim().split("\n");
var FIFA_2026_THIRD_PLACE_ASSIGNMENTS = new Map(FIFA_2026_THIRD_PLACE_ROWS.map((row) => {
	const [groups, assignment] = row.split(":");
	return [groups, assignment];
}));
//#endregion
//#region src/multiplayerLive.ts
var WORLD_CUP_GROUP_COUNT = 12;
var WORLD_CUP_GROUP_SIZE = 4;
var WORLD_CUP_GROUP_ROUNDS = 3;
var EURO_FIELD_SIZE = 24;
var EURO_GROUP_COUNT = 6;
var EURO_GROUP_SIZE = 4;
var EURO_GROUP_ROUNDS = 3;
var COPA_AMERICA_FIELD_SIZE = 16;
var COPA_AMERICA_GROUP_COUNT = 4;
var COPA_AMERICA_GROUP_SIZE = 4;
var COPA_AMERICA_GROUP_ROUNDS = 3;
var CLUB_WORLD_CUP_FIELD_SIZE = 32;
var CLUB_WORLD_CUP_GROUP_COUNT = 8;
var CLUB_WORLD_CUP_GROUP_SIZE = 4;
var CLUB_WORLD_CUP_GROUP_ROUNDS = 3;
var LIBERTADORES_FIELD_SIZE = 32;
var LIBERTADORES_GROUP_COUNT = 8;
var LIBERTADORES_GROUP_SIZE = 4;
var LIBERTADORES_GROUP_ROUNDS = 6;
var WEEKEND_GROUPS_FIELD_SIZE = 16;
var CHAMPIONS_FIELD_SIZE = 36;
var CHAMPIONS_LEAGUE_PHASE_ROUNDS = 8;
var COPA_DO_BRASIL_FIELD_SIZE = 64;
var PENALTY_KICK_BROADCAST_MINUTES = 4;
var GOAL_HOLD_MS = 1300;
var PENALTY_INCIDENT_HOLD_MS = 1100;
var EXTRA_TIME_HOLD_MS = 1200;
var SHOOTOUT_KICK_HOLD_MS = 900;
function isXI(v) {
	return Array.isArray(v) && v.length >= 11 && v.every((p) => p && typeof p === "object" && typeof p.name === "string" && typeof p.overall === "number" && typeof p.pos === "string");
}
function confirmedPlayers(players) {
	return players.filter((p) => p.draft_status === "confirmed" && isXI(p.xi)).sort((a, b) => a.slot_number - b.slot_number);
}
function teamFromPlayer(player, formationId) {
	const formation = FORMATIONS.find((f) => f.id === formationId) ?? FORMATIONS[0];
	return {
		id: player.id,
		name: player.display_name,
		shortName: `#${player.slot_number}`,
		colors: {
			primary: "#19713a",
			secondary: "#f0b313"
		},
		ratings: ratingsFromXI(player.xi ?? []),
		mods: combineMods(STYLE_MODS.balanced, formationMods(formation)),
		form: 0,
		isUser: false
	};
}
function byPlayerId(players) {
	return new Map(players.map((player) => [player.id, player]));
}
function pairAdjacent(players) {
	const pairs = [];
	for (let i = 0; i + 1 < players.length; i += 2) pairs.push([players[i], players[i + 1]]);
	return pairs;
}
function pairBestAgainstWorst(players) {
	const pairs = [];
	for (let i = 0; i < players.length / 2; i++) pairs.push([players[i], players[players.length - 1 - i]]);
	return pairs;
}
function singleRoundRobinPairings(room, players) {
	const schedule = singleRoundRobin(players.length);
	return schedule[Math.min(schedule.length - 1, Math.max(0, room.current_round))].map((f) => [players[f.home], players[f.away]]);
}
function roundRobinPairings(room, players) {
	const schedule = doubleRoundRobin(players.length);
	return schedule[Math.min(schedule.length - 1, Math.max(0, room.current_round))].map((f) => [players[f.home], players[f.away]]);
}
function emptyMultiplayerRows(playerIds) {
	return playerIds.map((playerId) => ({
		playerId,
		played: 0,
		w: 0,
		d: 0,
		l: 0,
		gf: 0,
		ga: 0,
		pts: 0
	}));
}
function rowsToTable(playerIds, rows) {
	const byId = new Map((rows ?? []).map((row) => [row.playerId, row]));
	return playerIds.map((playerId, team) => {
		const row = byId.get(playerId);
		return {
			team,
			pts: Math.max(0, row?.pts ?? 0),
			w: Math.max(0, row?.w ?? 0),
			d: Math.max(0, row?.d ?? 0),
			l: Math.max(0, row?.l ?? 0),
			gf: Math.max(0, row?.gf ?? 0),
			ga: Math.max(0, row?.ga ?? 0)
		};
	});
}
function tableToRows(playerIds, table, league, engineVersion) {
	return sortTable(table, league, engineVersion).map((row) => ({
		playerId: playerIds[row.team],
		played: row.w + row.d + row.l,
		w: row.w,
		d: row.d,
		l: row.l,
		gf: row.gf,
		ga: row.ga,
		pts: row.pts
	}));
}
function sortMultiplayerTableRows(rows, playerIds, league, engineVersion) {
	return tableToRows(playerIds, rowsToTable(playerIds, rows), league, engineVersion);
}
function applyFixtureRows(playerIds, rows, fixture, league, engineVersion) {
	const home = playerIds.indexOf(fixture.homePlayerId);
	const away = playerIds.indexOf(fixture.awayPlayerId);
	if (home < 0 || away < 0) return rows ?? emptyMultiplayerRows(playerIds);
	const table = rowsToTable(playerIds, rows);
	applyResult(table, home, away, {
		homeGoals: fixture.homeGoals,
		awayGoals: fixture.awayGoals
	});
	return tableToRows(playerIds, table, league, engineVersion);
}
function buildCompetitionGroups(room, participants, groupCount, groupSize) {
	const participantIds = new Set(participants.map((player) => player.id));
	const previous = room.live_state?.groups;
	if (previous?.length === groupCount && previous.every((group) => group.playerIds.length === groupSize && group.playerIds.every((id) => participantIds.has(id)))) return previous.map((group, index) => ({
		id: group.id || String.fromCharCode(65 + index),
		playerIds: [...group.playerIds],
		table: group.table?.length ? [...group.table] : emptyMultiplayerRows(group.playerIds)
	}));
	const buckets = Array.from({ length: groupCount }, () => []);
	const humans = participants.filter((player) => !player.is_cpu).sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id));
	const cpus = participants.filter((player) => player.is_cpu).sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id));
	humans.forEach((player, index) => {
		buckets[index % groupCount].push(player.id);
	});
	let cpuIndex = 0;
	for (let row = 0; row < groupSize; row++) for (const bucket of buckets) {
		if (bucket.length > row || cpuIndex >= cpus.length) continue;
		bucket.push(cpus[cpuIndex].id);
		cpuIndex++;
	}
	for (const bucket of buckets) while (bucket.length < groupSize) {
		const fallback = participants.find((player) => !bucket.includes(player.id));
		if (!fallback) break;
		bucket.push(fallback.id);
	}
	return buckets.map((playerIds, index) => ({
		id: String.fromCharCode(65 + index),
		playerIds: playerIds.slice(0, groupSize),
		table: emptyMultiplayerRows(playerIds.slice(0, groupSize))
	}));
}
function buildWorldCupGroups(room, participants) {
	return buildCompetitionGroups(room, participants, WORLD_CUP_GROUP_COUNT, WORLD_CUP_GROUP_SIZE);
}
function buildEuroGroups(room, participants) {
	return buildCompetitionGroups(room, participants, EURO_GROUP_COUNT, EURO_GROUP_SIZE);
}
function buildCopaAmericaGroups(room, participants) {
	return buildCompetitionGroups(room, participants, COPA_AMERICA_GROUP_COUNT, COPA_AMERICA_GROUP_SIZE);
}
function buildClubWorldCupGroups(room, participants) {
	return buildCompetitionGroups(room, participants, CLUB_WORLD_CUP_GROUP_COUNT, CLUB_WORLD_CUP_GROUP_SIZE);
}
function isWeekendGroupsRoom(room) {
	return room.competition === "weekend" && Number(room.capacity) === WEEKEND_GROUPS_FIELD_SIZE && !weekendRoomFormat(room);
}
function isWeekendKnockoutRoom(room) {
	return room.competition === "weekend" && !isWeekendGroupsRoom(room) && !weekendRoomFormat(room);
}
function playsLibertadoresFormat(room) {
	return room.competition === "libertadores" || room.competition === "sudamericana" || isWeekendGroupsRoom(room);
}
function libertadoresFieldSize(room) {
	return isWeekendGroupsRoom(room) ? WEEKEND_GROUPS_FIELD_SIZE : LIBERTADORES_FIELD_SIZE;
}
function buildLibertadoresGroups(room, participants) {
	return buildCompetitionGroups(room, participants, isWeekendGroupsRoom(room) ? WEEKEND_GROUPS_FIELD_SIZE / LIBERTADORES_GROUP_SIZE : LIBERTADORES_GROUP_COUNT, LIBERTADORES_GROUP_SIZE);
}
function groupStageFixtures(room, groups, playersById, roundNumber, schedule) {
	const localRound = schedule[Math.min(schedule.length - 1, Math.max(0, room.current_round))];
	const fixtures = [];
	for (const group of groups) for (const local of localRound) {
		const home = playersById.get(group.playerIds[local.home]);
		const away = playersById.get(group.playerIds[local.away]);
		if (!home || !away) continue;
		fixtures.push(fixtureFor(room, roundNumber, [home, away], fixtures.length, { groupId: group.id }));
	}
	return fixtures;
}
function applyGroupStageFixtures(groups, fixtures) {
	return groups.map((group) => {
		let table = group.table?.length ? group.table : emptyMultiplayerRows(group.playerIds);
		for (const fixture of fixtures.filter((f) => f.groupId === group.id)) table = applyFixtureRows(group.playerIds, table, fixture);
		return {
			...group,
			table
		};
	});
}
function sortedGroupRows(group) {
	return sortMultiplayerTableRows(group.table, group.playerIds);
}
function fallbackWorldCupQualifiers(groups, thirds) {
	const qualifiers = [];
	for (const group of groups) for (const row of sortedGroupRows(group).slice(0, 2)) qualifiers.push(row.playerId);
	qualifiers.push(...thirds.slice(0, 8).map(({ player }) => player.id));
	return qualifiers;
}
function worldCupQualifiers(_room, groups, playersById) {
	const rankedByGroup = /* @__PURE__ */ new Map();
	const thirds = [];
	for (const group of groups) {
		const sorted = sortedGroupRows(group);
		rankedByGroup.set(group.id, sorted);
		const third = sorted[2];
		const player = third ? playersById.get(third.playerId) : null;
		if (third && player) thirds.push({
			groupId: group.id,
			player,
			row: third
		});
	}
	thirds.sort((a, b) => b.row.pts - a.row.pts || b.row.gf - b.row.ga - (a.row.gf - a.row.ga) || b.row.gf - a.row.gf || a.player.slot_number - b.player.slot_number);
	const thirdByGroup = new Map(thirds.slice(0, 8).map(({ groupId, player }) => [groupId, player.id]));
	const thirdGroupsKey = Array.from(thirdByGroup.keys()).sort().join("");
	const assignment = FIFA_2026_THIRD_PLACE_ASSIGNMENTS.get(thirdGroupsKey);
	if (!assignment) return fallbackWorldCupQualifiers(groups, thirds);
	const thirdTargetToGroup = /* @__PURE__ */ new Map();
	for (let i = 0; i < assignment.length; i++) thirdTargetToGroup.set(FIFA_2026_THIRD_TARGETS[i], assignment[i]);
	const ids = [];
	for (const slot of FIFA_2026_ROUND_OF_32_SLOTS) {
		const home = rankedByGroup.get(slot.homeGroup)?.[slot.homeRank - 1]?.playerId;
		const away = "awayThirdTarget" in slot ? thirdByGroup.get(thirdTargetToGroup.get(slot.awayThirdTarget) ?? "") : rankedByGroup.get(slot.awayGroup)?.[slot.awayRank - 1]?.playerId;
		if (!home || !away) return fallbackWorldCupQualifiers(groups, thirds);
		ids.push(home, away);
	}
	return ids;
}
function libertadoresQualifiers(groups) {
	const ranked = groups.map(sortedGroupRows);
	const winners = ranked.map((rows) => rows[0]?.playerId).filter((id) => !!id);
	const runnersUp = ranked.map((rows) => rows[1]?.playerId).filter((id) => !!id);
	if (winners.length !== groups.length || runnersUp.length !== groups.length) return [];
	const ids = [];
	for (let i = 0; i < winners.length; i++) ids.push(winners[i], runnersUp[runnersUp.length - 1 - i]);
	return ids;
}
function sudamericanaQualifiers(groups) {
	if (groups.length !== LIBERTADORES_GROUP_COUNT) return [];
	const ranked = groups.map(sortedGroupRows);
	const ids = [
		0,
		1,
		2
	].flatMap((place) => ranked.map((rows) => rows[place]?.playerId));
	return ids.every((id) => !!id) ? ids : [];
}
function sudamericanaPlayoffFieldIds(qualifiers) {
	const n = LIBERTADORES_GROUP_COUNT;
	return Array.from({ length: n }, (_, k) => [qualifiers[n + k], qualifiers[2 * n + (k + 1) % n]]).flat();
}
function sudamericanaRoundOf16Ids(qualifiers, playoffWinners) {
	const n = LIBERTADORES_GROUP_COUNT;
	if (playoffWinners.length !== n) return [];
	return Array.from({ length: n }, (_, k) => [qualifiers[k], playoffWinners[(k + n / 2) % n]]).flat();
}
function playoffKnockoutField(room, advancingCount) {
	return (room.competition === "champions" || room.competition === "sudamericana") && advancingCount === 24;
}
function knockoutPlayoffFieldIds(room, qualifiers) {
	return room.competition === "sudamericana" ? sudamericanaPlayoffFieldIds(qualifiers) : championsPlayoffFieldIds(qualifiers);
}
function knockoutRoundOf16Ids(room, qualifiers, playoffWinners) {
	return room.competition === "sudamericana" ? sudamericanaRoundOf16Ids(qualifiers, playoffWinners) : championsRoundOf16Ids(qualifiers, playoffWinners);
}
function euroQualifiers(groups) {
	if (groups.length !== EURO_GROUP_COUNT) return [];
	const rankedGroups = {};
	const thirds = [];
	for (const [groupIndex, group] of groups.entries()) {
		const groupId = EURO_GROUP_IDS[groupIndex];
		if (!groupId) return [];
		const sorted = sortedGroupRows(group);
		const winner = sorted[0]?.playerId;
		const runnerUp = sorted[1]?.playerId;
		const third = sorted[2];
		if (!winner || !runnerUp || !third) return [];
		rankedGroups[groupId] = {
			winner,
			runnerUp,
			third: third.playerId
		};
		thirds.push({
			groupId,
			row: third,
			stableOrder: groupIndex
		});
	}
	thirds.sort((a, b) => compareEuroThirdPlaceRows({
		...a.row,
		stableOrder: a.stableOrder
	}, {
		...b.row,
		stableOrder: b.stableOrder
	}));
	return euroRoundOf16Pairings(rankedGroups, thirds.slice(0, 4).map(({ groupId }) => groupId)).flatMap(([home, away]) => [home, away]);
}
function pairedGroupQualifiers(groups, groupCount) {
	if (groups.length !== groupCount || groupCount % 2 !== 0) return [];
	const ranked = groups.map(sortedGroupRows);
	const qualifiers = [];
	for (let index = 0; index < groupCount; index += 2) {
		const firstGroup = ranked[index];
		const secondGroup = ranked[index + 1];
		const firstWinner = firstGroup?.[0]?.playerId;
		const firstRunnerUp = firstGroup?.[1]?.playerId;
		const secondWinner = secondGroup?.[0]?.playerId;
		const secondRunnerUp = secondGroup?.[1]?.playerId;
		if (!firstWinner || !firstRunnerUp || !secondWinner || !secondRunnerUp) return [];
		qualifiers.push(firstWinner, secondRunnerUp, secondWinner, firstRunnerUp);
	}
	return new Set(qualifiers).size === groupCount * 2 ? qualifiers : [];
}
function singleLegKnockoutPlayers(room, playersById) {
	return (room.live_state?.advancingPlayerIds ?? []).map((id) => playersById.get(id)).filter((player) => !!player);
}
function worldCupKnockoutLabel(fieldSize) {
	if (fieldSize >= 32) return "16 avos";
	if (fieldSize === 16) return "Oitavas";
	if (fieldSize === 8) return "Quartas";
	if (fieldSize === 4) return "Semifinal";
	return "Final";
}
function continentalKnockoutLabel(fieldSize) {
	if (fieldSize === 32) return "16 avos";
	if (fieldSize === 24) return "play-off";
	if (fieldSize === 16) return "Oitavas";
	if (fieldSize === 8) return "Quartas";
	if (fieldSize === 4) return "Semifinal";
	return "Final";
}
function continentalTwoLeggedFieldSize(fieldSize) {
	return fieldSize === 24 || fieldSize === 16 || fieldSize === 8 || fieldSize === 4;
}
function continentalLegLabel(label, leg) {
	return `${label} — ${leg === 1 ? "ida" : "volta"}`;
}
function continentalTieId(room, label, index) {
	return `${room.competition}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${index + 1}`;
}
function continentalKnockoutLeg(room, fieldSize, label) {
	if (room.competition !== "weekend" && !continentalTwoLeggedFieldSize(fieldSize)) return null;
	const previous = room.live_state;
	return previous?.knockoutLeg === 1 && previous.knockoutStageLabel === label ? 2 : 1;
}
function sortedRowsForPlayerIds(rows, ids) {
	return sortMultiplayerTableRows(rows ?? [], ids);
}
function championsLeaguePairings(room, players) {
	return (singleRoundRobin(players.length)[Math.min(CHAMPIONS_LEAGUE_PHASE_ROUNDS - 1, Math.max(0, room.current_round))] ?? []).map((fixture) => [players[fixture.home], players[fixture.away]]);
}
function championsQualifiers(rows, participants) {
	return sortedRowsForPlayerIds(rows, playerIds(participants)).slice(0, 24).map((row) => row.playerId);
}
function championsPlayoffFieldIds(qualifiers) {
	const seeded = qualifiers.slice(8, 16);
	const unseeded = qualifiers.slice(16, 24).reverse();
	const ids = [];
	for (let i = 0; i < Math.min(seeded.length, unseeded.length); i++) ids.push(seeded[i], unseeded[i]);
	return ids;
}
function championsRoundOf16Ids(qualifiers, playoffWinners) {
	const direct = qualifiers.slice(0, 8);
	const ids = [];
	for (let i = 0; i < direct.length; i++) {
		const winner = playoffWinners[playoffWinners.length - 1 - i] ?? playoffWinners[i];
		if (winner) ids.push(direct[i], winner);
	}
	return ids;
}
function championsKnockoutFieldIds(room) {
	const advancing = room.live_state?.advancingPlayerIds ?? [];
	return playoffKnockoutField(room, advancing.length) ? knockoutPlayoffFieldIds(room, advancing) : advancing;
}
function continentalKnockoutPlayers(room, playersById) {
	return (room.competition === "champions" || room.competition === "sudamericana" ? championsKnockoutFieldIds(room) : room.live_state?.advancingPlayerIds ?? []).map((id) => playersById.get(id)).filter((player) => !!player);
}
function freeGoalMinute(candidate, from, to, blocked) {
	if (!blocked?.has(candidate)) return candidate;
	for (let offset = 1; offset <= to - from; offset++) {
		const later = candidate + offset;
		if (later <= to && !blocked.has(later)) return later;
		const earlier = candidate - offset;
		if (earlier >= from && !blocked.has(earlier)) return earlier;
	}
	return candidate;
}
function goalMinutes(goals, rng, from = 6, to = 88, blocked) {
	const span = Math.max(1, to - from + 1);
	return Array.from({ length: goals }, () => freeGoalMinute(from + Math.floor(rng() * span), from, to, blocked)).sort((a, b) => a - b);
}
function goalEvents(player, goals, team, rng, from = 6, to = 88, blocked) {
	const xi = player.xi ?? [];
	const scorers = pickScorers(xi, goals, rng);
	const minutes = goalMinutes(scorers.length, rng, from, to, blocked);
	return scorers.map((scorer, index) => ({
		minute: minutes[index],
		team,
		scorer,
		assist: pickAssist(xi, scorer, rng)
	}));
}
function penaltySide(team) {
	return team === "user" ? "home" : "away";
}
function fixtureFor(room, roundNumber, pair, index, options = {}) {
	const [home, away] = pair;
	const rng = mulberry32((room.seed >>> 0 ^ Math.imul(roundNumber, 2246822507) ^ Math.imul(index + 1, 3266489909)) >>> 0);
	const homeTeam = teamFromPlayer(home, multiplayerPlayerFormationId(home, room));
	const awayTeam = teamFromPlayer(away, multiplayerPlayerFormationId(away, room));
	const neutral = options.neutral ?? (isWorldCupMultiplayerCompetition(room.competition) || room.competition === "euro" || room.competition === "copaamerica" || room.competition === "clubworldcup" || weekendRoomFormat(room) !== null);
	const score = simMatch(homeTeam, awayTeam, rng, true, neutral);
	const penalties = simulatePenaltyIncidents([{
		team: "user",
		xi: home.xi ?? [],
		opponentXI: away.xi ?? []
	}, {
		team: "opp",
		xi: away.xi ?? [],
		opponentXI: home.xi ?? []
	}], 0, 90, rng);
	const penaltyBlockedMinutes = new Set(penalties.incidents.map((incident) => incident.minute));
	const penaltyEvents = penalties.goals.map((goal) => ({
		minute: goal.minute,
		team: penaltySide(goal.team),
		scorer: goal.scorer,
		penalty: true
	}));
	const ownGoalEvents = simulateOwnGoalEvents([{
		team: "user",
		xi: home.xi ?? []
	}, {
		team: "opp",
		xi: away.xi ?? []
	}], 1, 90, rng, penaltyBlockedMinutes).map((goal) => ({
		minute: goal.minute,
		team: penaltySide(goal.team),
		scorer: goal.scorer,
		ownGoal: true
	}));
	const penaltyHomeGoals = penaltyEvents.filter((event) => event.team === "home").length;
	const penaltyAwayGoals = penaltyEvents.filter((event) => event.team === "away").length;
	const ownGoalHomeGoals = ownGoalEvents.filter((event) => event.team === "home").length;
	const ownGoalAwayGoals = ownGoalEvents.filter((event) => event.team === "away").length;
	let homeGoals = score.homeGoals + penaltyHomeGoals + ownGoalHomeGoals;
	let awayGoals = score.awayGoals + penaltyAwayGoals + ownGoalAwayGoals;
	let duration = 90;
	let extraHomeGoals = 0;
	let extraAwayGoals = 0;
	let shootoutHomeGoals = null;
	let shootoutAwayGoals = null;
	let shootout;
	const events = [
		...goalEvents(home, score.homeGoals, "home", rng, 6, 88, penaltyBlockedMinutes),
		...goalEvents(away, score.awayGoals, "away", rng, 6, 88, penaltyBlockedMinutes),
		...penaltyEvents,
		...ownGoalEvents
	];
	const incidents = penalties.incidents.map((incident) => ({
		minute: incident.minute,
		icon: incident.icon,
		text: incident.text,
		team: incident.team ? penaltySide(incident.team) : void 0,
		penalty: incident.penalty,
		taker: incident.taker
	}));
	let winnerPlayerId = null;
	let note = null;
	let aggregateHomeGoals = null;
	let aggregateAwayGoals = null;
	if (options.aggregateFirstLeg && options.aggregateFirstLeg.homeGoals != null && options.aggregateFirstLeg.awayGoals != null) {
		const decision = decideTwoLegScores({
			homeGoals: options.aggregateFirstLeg.homeGoals,
			awayGoals: options.aggregateFirstLeg.awayGoals
		}, {
			homeGoals,
			awayGoals
		}, homeTeam, awayTeam, home.xi ?? [], away.xi ?? [], rng, room.mode, neutral);
		aggregateHomeGoals = decision.aggregate.a;
		aggregateAwayGoals = decision.aggregate.b;
		if (decision.et) {
			duration = 120;
			extraHomeGoals = decision.et.a;
			extraAwayGoals = decision.et.b;
			homeGoals += extraHomeGoals;
			awayGoals += extraAwayGoals;
			events.push(...goalEvents(home, extraHomeGoals, "home", rng, 91, 120), ...goalEvents(away, extraAwayGoals, "away", rng, 91, 120));
			note = decision.decidedByPens ? "penaltis" : "prorrogacao";
		}
		if (decision.pens) {
			shootoutHomeGoals = decision.pens.a;
			shootoutAwayGoals = decision.pens.b;
			shootout = decision.shootout?.map((kick) => ({
				team: kick.side === "a" ? "home" : "away",
				taker: kick.taker,
				scored: kick.scored
			}));
			note = "penaltis";
		}
		winnerPlayerId = decision.winner === "a" ? home.id : away.id;
	} else if (options.knockout) if (homeGoals > awayGoals) winnerPlayerId = home.id;
	else if (awayGoals > homeGoals) winnerPlayerId = away.id;
	else {
		if (room.mode !== "copadobrasil" && room.mode !== "knockout2002") {
			duration = 120;
			const extra = simExtraTime(homeTeam, awayTeam, rng, neutral);
			extraHomeGoals = extra.homeGoals;
			extraAwayGoals = extra.awayGoals;
			homeGoals += extraHomeGoals;
			awayGoals += extraAwayGoals;
			events.push(...goalEvents(home, extraHomeGoals, "home", rng, 91, 120), ...goalEvents(away, extraAwayGoals, "away", rng, 91, 120));
		}
		if (homeGoals > awayGoals) {
			winnerPlayerId = home.id;
			note = "prorrogacao";
		} else if (awayGoals > homeGoals) {
			winnerPlayerId = away.id;
			note = "prorrogacao";
		} else {
			const pens = runShootoutWithXI(0, 1, home.xi ?? [], away.xi ?? [], rng);
			shootoutHomeGoals = pens.a;
			shootoutAwayGoals = pens.b;
			shootout = pens.kicks.map((kick) => ({
				team: kick.side === "a" ? "home" : "away",
				taker: kick.taker,
				scored: kick.scored
			}));
			winnerPlayerId = pens.winner === 0 ? home.id : away.id;
			note = "penaltis";
		}
	}
	events.sort((a, b) => a.minute - b.minute || (a.team === "home" ? -1 : 1));
	incidents.sort((a, b) => a.minute - b.minute || a.icon.localeCompare(b.icon));
	const broadcastDuration = duration + (shootout?.length ?? 0) * PENALTY_KICK_BROADCAST_MINUTES;
	return {
		id: `r${roundNumber}-m${index + 1}`,
		groupId: options.groupId ?? null,
		tieId: options.tieId ?? null,
		tieLeg: options.tieLeg ?? null,
		homePlayerId: home.id,
		awayPlayerId: away.id,
		homeName: home.display_name,
		awayName: away.display_name,
		regularHomeGoals: score.homeGoals + penaltyHomeGoals + ownGoalHomeGoals,
		regularAwayGoals: score.awayGoals + penaltyAwayGoals + ownGoalAwayGoals,
		extraHomeGoals,
		extraAwayGoals,
		penaltyHomeGoals: shootoutHomeGoals,
		penaltyAwayGoals: shootoutAwayGoals,
		aggregateHomeGoals,
		aggregateAwayGoals,
		duration,
		broadcastDuration,
		homeGoals,
		awayGoals,
		events,
		incidents,
		shootout,
		winnerPlayerId,
		note
	};
}
function multiplayerFixtureHoldEvents(fixture) {
	const byMinute = /* @__PURE__ */ new Map();
	const add = (minute, holdMs) => {
		if (!Number.isFinite(minute) || minute < 0) return;
		byMinute.set(minute, Math.max(byMinute.get(minute) ?? 0, holdMs));
	};
	for (const event of fixture.events ?? []) add(event.minute, GOAL_HOLD_MS);
	for (const incident of fixture.incidents ?? []) add(incident.minute, PENALTY_INCIDENT_HOLD_MS);
	if ((fixture.duration ?? 90) > 90) {
		add(90, EXTRA_TIME_HOLD_MS);
		add(120, EXTRA_TIME_HOLD_MS);
	}
	const duration = fixture.duration ?? 90;
	(fixture.shootout ?? []).forEach((_, index) => {
		add(duration + (index + 1) * PENALTY_KICK_BROADCAST_MINUTES, SHOOTOUT_KICK_HOLD_MS);
	});
	return Array.from(byMinute, ([minute, holdMs]) => ({
		minute,
		holdMs
	})).sort((a, b) => a.minute - b.minute);
}
function multiplayerFixtureHoldMs(fixture) {
	return multiplayerFixtureHoldEvents(fixture).reduce((sum, event) => sum + event.holdMs, 0);
}
function multiplayerLiveHoldMs(fixtures) {
	return fixtures.reduce((max, fixture) => Math.max(max, multiplayerFixtureHoldMs(fixture)), 0);
}
function maxFixtureDuration(fixtures) {
	return fixtures.reduce((max, fixture) => Math.max(max, fixture.broadcastDuration ?? fixture.duration ?? 90), 90);
}
function bracketFixtureFromLive(fixture) {
	return {
		id: fixture.id,
		tieId: fixture.tieId ?? null,
		tieLeg: fixture.tieLeg ?? null,
		homePlayerId: fixture.homePlayerId,
		awayPlayerId: fixture.awayPlayerId,
		homeName: fixture.homeName,
		awayName: fixture.awayName,
		homeGoals: fixture.homeGoals,
		awayGoals: fixture.awayGoals,
		regularHomeGoals: fixture.regularHomeGoals ?? null,
		regularAwayGoals: fixture.regularAwayGoals ?? null,
		extraHomeGoals: fixture.extraHomeGoals ?? null,
		extraAwayGoals: fixture.extraAwayGoals ?? null,
		penaltyHomeGoals: fixture.penaltyHomeGoals ?? null,
		penaltyAwayGoals: fixture.penaltyAwayGoals ?? null,
		aggregateHomeGoals: fixture.aggregateHomeGoals ?? null,
		aggregateAwayGoals: fixture.aggregateAwayGoals ?? null,
		duration: fixture.duration ?? 90,
		winnerPlayerId: fixture.winnerPlayerId ?? null,
		note: fixture.note ?? null
	};
}
function resolvedBracketRound(label, fixtures, simulated = false) {
	return {
		label,
		fixtures: fixtures.map(bracketFixtureFromLive),
		simulated
	};
}
function previewBracketRound(label, ids, playersById) {
	const fixtures = [];
	for (let i = 0; i + 1 < ids.length; i += 2) {
		const home = playersById.get(ids[i]);
		const away = playersById.get(ids[i + 1]);
		if (!home || !away) continue;
		fixtures.push({
			id: `preview-${label}-${i / 2 + 1}`,
			homePlayerId: home.id,
			awayPlayerId: away.id,
			homeName: home.display_name,
			awayName: away.display_name,
			homeGoals: null,
			awayGoals: null,
			winnerPlayerId: null,
			note: null
		});
	}
	return fixtures.length ? {
		label,
		fixtures
	} : null;
}
function upsertBracketRound(existing, round) {
	if (!round) return existing ? [...existing] : [];
	return [...(existing ?? []).filter((r) => r.label !== round.label), round];
}
function bracketRound(existing, label) {
	return existing?.find((round) => round.label === label) ?? null;
}
function continentalFirstLegFixture(room, label, tieId, index) {
	return bracketRound(room.live_state?.bracket, label)?.fixtures.find((fixture) => (fixture.tieId ? fixture.tieId === tieId : fixture.id.endsWith(`m${index + 1}`)) && (fixture.tieLeg == null || fixture.tieLeg === 1) && fixture.homeGoals != null && fixture.awayGoals != null) ?? null;
}
function appendPreviewBracket(bracket, ids, playersById) {
	if (ids.length < 2) return bracket;
	return upsertBracketRound(bracket, previewBracketRound(worldCupKnockoutLabel(ids.length), ids, playersById));
}
function humanIds(players) {
	return new Set(players.filter((player) => !player.is_cpu).map((player) => player.id));
}
function allHumansEliminated(advancingPlayerIds, humans) {
	return humans.size > 0 && !advancingPlayerIds.some((id) => humans.has(id));
}
function championFor(ids, playersById) {
	const championPlayerId = ids[0] ?? null;
	return {
		championPlayerId,
		championName: (championPlayerId ? playersById.get(championPlayerId) : null)?.display_name ?? null
	};
}
function eliminationLabelsFor(existing, playerIds, label) {
	const next = { ...existing ?? {} };
	for (const id of playerIds ?? []) if (!next[id]) next[id] = label;
	return Object.keys(next).length ? next : void 0;
}
function playerOverall(player) {
	return typeof player.average === "number" ? player.average : ratingsFromXI(player.xi ?? []).overall;
}
function playersStrongFirst(players) {
	return [...players].sort((a, b) => playerOverall(b) - playerOverall(a) || a.slot_number - b.slot_number || a.id.localeCompare(b.id));
}
function idsStrongFirst(ids, playersById) {
	return playersStrongFirst(ids.map((id) => playersById.get(id)).filter((player) => !!player)).map((player) => player.id);
}
function seededPairingIds(ids, playersById) {
	return pairBestAgainstWorst(idsStrongFirst(ids, playersById).map((id) => playersById.get(id))).flatMap(([a, b]) => [a.id, b.id]);
}
function adjacentPairingIds(ids, playersById) {
	const ordered = [];
	for (let i = 0; i + 1 < ids.length; i += 2) ordered.push(...idsStrongFirst([ids[i], ids[i + 1]], playersById));
	return ordered;
}
function fixedCopaBracketIds(room, ids, playersById) {
	const ordered = idsStrongFirst(ids, playersById);
	const bandSize = Math.max(1, Math.ceil(ordered.length / 4));
	const rng = mulberry32((room.seed >>> 0 ^ 1128546869) >>> 0);
	const banded = [];
	for (let start = 0; start < ordered.length; start += bandSize) banded.push(...shuffle(ordered.slice(start, start + bandSize), rng));
	return adjacentPairingIds(bracketSlots(ordered.length).map((seed) => banded[seed]), playersById);
}
function playersForIds(ids, playersById) {
	return ids.map((id) => playersById.get(id)).filter((player) => !!player);
}
function copaDoBrasilStage(currentRound) {
	if (currentRound === 0) return {
		label: "1ª fase",
		leg: null,
		twoLegged: false,
		freshStart: 0,
		freshCount: 16
	};
	if (currentRound === 1) return {
		label: "2ª fase",
		leg: null,
		twoLegged: false,
		freshStart: 16,
		freshCount: 8
	};
	if (currentRound === 2) return {
		label: "3ª fase",
		leg: null,
		twoLegged: false,
		freshStart: 24,
		freshCount: 8
	};
	if (currentRound === 3) return {
		label: "4ª fase",
		leg: null,
		twoLegged: false,
		freshStart: 32,
		freshCount: 8
	};
	if (currentRound === 4) return {
		label: "5ª fase",
		leg: 1,
		twoLegged: true,
		freshStart: 40,
		freshCount: 24
	};
	if (currentRound === 5) return {
		label: "5ª fase",
		leg: 2,
		twoLegged: true
	};
	if (currentRound === 6) return {
		label: "Oitavas",
		leg: 1,
		twoLegged: true
	};
	if (currentRound === 7) return {
		label: "Oitavas",
		leg: 2,
		twoLegged: true
	};
	if (currentRound === 8) return {
		label: "Quartas",
		leg: 1,
		twoLegged: true
	};
	if (currentRound === 9) return {
		label: "Quartas",
		leg: 2,
		twoLegged: true
	};
	if (currentRound === 10) return {
		label: "Semifinal",
		leg: 1,
		twoLegged: true
	};
	if (currentRound === 11) return {
		label: "Semifinal",
		leg: 2,
		twoLegged: true
	};
	if (currentRound === 12) return {
		label: "Final",
		leg: null,
		twoLegged: false
	};
	return null;
}
function copaDoBrasilEntrantsWeakFirst(participants) {
	return [...participants].sort((a, b) => playerOverall(a) - playerOverall(b) || a.slot_number - b.slot_number || a.id.localeCompare(b.id));
}
function copaDoBrasilFieldIds(room, participants, playersById, stage) {
	let ids = [...room.live_state?.advancingPlayerIds ?? []];
	if (stage.freshStart !== void 0 && stage.freshCount !== void 0 && stage.leg !== 2) {
		const fresh = copaDoBrasilEntrantsWeakFirst(participants).slice(stage.freshStart, stage.freshStart + stage.freshCount).map((player) => player.id);
		ids = [...ids, ...fresh];
	}
	if (room.current_round === 0) return seededPairingIds(ids, playersById);
	if (room.current_round > 0 && room.current_round < 4) return seededPairingIds(ids, playersById);
	if (room.current_round === 4) return fixedCopaBracketIds(room, ids, playersById);
	if (stage.leg === 2) return ids;
	return adjacentPairingIds(ids, playersById);
}
function copaDoBrasilRemainingIds(participants, currentRound, advancingPlayerIds) {
	const futureStart = currentRound === 0 ? 16 : currentRound === 1 ? 24 : currentRound === 2 ? 32 : currentRound === 3 ? 40 : COPA_DO_BRASIL_FIELD_SIZE;
	return [...advancingPlayerIds, ...copaDoBrasilEntrantsWeakFirst(participants).slice(futureStart).map((player) => player.id)];
}
var BRASILEIRAO_KNOCKOUT_SHAPE = {
	fieldSize: 26,
	leagueRounds: 25,
	qualifiers: 8,
	knockoutLegs: 2,
	knockoutRounds: 3
};
var LEAGUE_KNOCKOUT_DRAW_SALT = 1263480882;
function leagueKnockoutRoomShape(room) {
	if (!isLeagueKnockoutMultiplayerCompetition(room.competition)) return null;
	const format = leagueProfile(multiplayerCompetitionConfig(room.competition).league).regularPhase;
	if (!format) return BRASILEIRAO_KNOCKOUT_SHAPE;
	const shape = regularPhaseShape(format);
	return {
		format,
		fieldSize: format.teams,
		leagueRounds: shape.rounds,
		qualifiers: shape.qualifiers,
		knockoutLegs: format.knockoutLegs,
		knockoutRounds: shape.knockoutRounds
	};
}
function leagueKnockoutSchedule(room, participants, shape) {
	if (!shape.format) return null;
	const teams = participants.map((player) => teamFromPlayer(player, multiplayerPlayerFormationId(player, room)));
	const { zones, fixtures } = regularPhaseSchedule(shape.format, teams, mulberry32((room.seed >>> 0 ^ LEAGUE_KNOCKOUT_DRAW_SALT) >>> 0));
	return {
		...zones ? { zones: zones.map((zone) => zone.map((team) => participants[team].id)) } : {},
		rounds: fixtures.map((round) => round.map((fixture) => [participants[fixture.home], participants[fixture.away]]))
	};
}
function leagueKnockoutPairings(room, participants, schedule) {
	if (!schedule) return singleRoundRobinPairings(room, participants);
	return schedule.rounds[Math.min(schedule.rounds.length - 1, Math.max(0, room.current_round))];
}
function leagueKnockoutStage(shape, currentRound) {
	const offset = currentRound - shape.leagueRounds;
	if (offset < 0) return null;
	const stageIndex = Math.floor(offset / shape.knockoutLegs);
	if (stageIndex >= shape.knockoutRounds) return null;
	return {
		label: continentalKnockoutLabel(shape.qualifiers >> stageIndex),
		leg: shape.knockoutLegs === 2 ? offset % 2 === 0 ? 1 : 2 : null
	};
}
function leagueKnockoutSeedOrder(room, participants, shape, schedule, table) {
	if (!shape.format) return table?.map((row) => row.playerId) ?? [];
	const ids = playerIds(participants);
	const rows = rowsToTable(ids, table);
	const sort = (zoneRows) => sortTable(zoneRows, room.league, room.engine_version);
	return regularPhaseSeedOrder(schedule?.zones ? schedule.zones.map((zone) => sort(zone.map((id) => rows[ids.indexOf(id)]))) : [sort(rows)], shape.format.qualifiersPerZone, sort).map((team) => ids[team]);
}
function seedOrderPairingIds(ids, seedOrder) {
	const ordered = [...ids].sort((a, b) => seedOrder.indexOf(a) - seedOrder.indexOf(b));
	const paired = [];
	for (let i = 0; i < ordered.length / 2; i++) paired.push(ordered[i], ordered[ordered.length - 1 - i]);
	return paired;
}
function leagueKnockoutFieldIds(room, participants, shape, schedule) {
	return seedOrderPairingIds(room.live_state?.advancingPlayerIds ?? [], leagueKnockoutSeedOrder(room, participants, shape, schedule, room.live_state?.table));
}
function leagueKnockoutZoneGroups(zones, table) {
	return zones.map((zone, index) => ({
		id: String.fromCharCode(65 + index),
		playerIds: [...zone],
		table: table.filter((row) => zone.includes(row.playerId))
	}));
}
function simulateRemainingSingleLegKnockout(room, startingIds, playersById, startRoundNumber, bracket, scorers, assists) {
	let ids = [...startingIds];
	let nextBracket = [...bracket];
	let nextScorers = scorers ?? [];
	let nextAssists = assists ?? [];
	let roundNumber = startRoundNumber;
	let guard = 0;
	while (ids.length > 1 && guard++ < 8) {
		const players = ids.map((id) => playersById.get(id)).filter((player) => !!player);
		if (players.length < 2 || players.length % 2 !== 0) break;
		const fixtures = pairAdjacent(players).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }));
		nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(worldCupKnockoutLabel(players.length), fixtures, true));
		nextScorers = updateScorers(nextScorers, fixtures);
		nextAssists = updateAssists(nextAssists, fixtures);
		ids = fixtures.map((fixture) => fixture.winnerPlayerId).filter((id) => !!id);
		roundNumber += 1;
	}
	return {
		bracket: nextBracket,
		scorers: nextScorers,
		assists: nextAssists,
		...championFor(ids, playersById)
	};
}
function simulateRemainingContinental(room, startingIds, playersById, startRoundNumber, bracket, scorers, assists) {
	let ids = [...startingIds];
	let nextBracket = [...bracket];
	let nextScorers = scorers ?? [];
	let nextAssists = assists ?? [];
	let roundNumber = startRoundNumber;
	let guard = 0;
	while (ids.length > 1 && guard++ < 8) {
		const championsPlayoff = playoffKnockoutField(room, ids.length);
		const players = (championsPlayoff ? knockoutPlayoffFieldIds(room, ids) : ids).map((id) => playersById.get(id)).filter((player) => !!player);
		if (players.length < 2 || players.length % 2 !== 0) break;
		const label = continentalKnockoutLabel(ids.length);
		const twoLegged = room.competition === "weekend" || continentalTwoLeggedFieldSize(ids.length);
		const fixtures = twoLegged ? pairAdjacent(players).flatMap((pair, index) => {
			const tieId = continentalTieId(room, label, index);
			const firstLeg = fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
				tieId,
				tieLeg: 1
			});
			return [firstLeg, fixtureFor(room, roundNumber + 1, pair, index, {
				tieId,
				tieLeg: 2,
				aggregateFirstLeg: firstLeg
			})];
		}) : pairAdjacent(players).map((pair, index) => fixtureFor(room, roundNumber, pair, index, {
			knockout: true,
			neutral: true
		}));
		nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(continentalKnockoutLabel(ids.length), fixtures, true));
		nextScorers = updateScorers(nextScorers, fixtures);
		nextAssists = updateAssists(nextAssists, fixtures);
		const winners = fixtures.filter((fixture) => fixture.winnerPlayerId).map((fixture) => fixture.winnerPlayerId).filter((id) => !!id);
		ids = championsPlayoff ? knockoutRoundOf16Ids(room, ids, winners) : winners;
		roundNumber += twoLegged ? 2 : 1;
	}
	return {
		bracket: nextBracket,
		scorers: nextScorers,
		assists: nextAssists,
		...championFor(ids, playersById)
	};
}
function simulateRemainingCopaDoBrasil(room, startingIds, participants, playersById, startCurrentRound, bracket, scorers, assists) {
	let ids = [...startingIds];
	let currentRound = startCurrentRound;
	let nextBracket = [...bracket];
	let nextScorers = scorers ?? [];
	let nextAssists = assists ?? [];
	const entrants = copaDoBrasilEntrantsWeakFirst(participants);
	while (currentRound <= 12) {
		const stage = copaDoBrasilStage(currentRound);
		if (!stage || stage.leg === 2) break;
		if (stage.freshStart !== void 0 && stage.freshCount !== void 0) ids.push(...entrants.slice(stage.freshStart, stage.freshStart + stage.freshCount).map((player) => player.id));
		const fieldIds = currentRound < 4 ? seededPairingIds(ids, playersById) : currentRound === 4 ? fixedCopaBracketIds(room, ids, playersById) : adjacentPairingIds(ids, playersById);
		const players = playersForIds(fieldIds, playersById);
		if (players.length !== fieldIds.length || players.length % 2 !== 0) break;
		const pairs = pairAdjacent(players);
		const fixtures = stage.twoLegged ? pairs.flatMap((pair, index) => {
			const tieId = continentalTieId(room, stage.label, index);
			const firstLeg = fixtureFor(room, currentRound + 1, [pair[1], pair[0]], index, {
				tieId,
				tieLeg: 1
			});
			return [firstLeg, fixtureFor(room, currentRound + 2, pair, index, {
				tieId,
				tieLeg: 2,
				aggregateFirstLeg: firstLeg
			})];
		}) : pairs.map((pair, index) => fixtureFor(room, currentRound + 1, [pair[1], pair[0]], index, {
			knockout: true,
			neutral: currentRound === 12
		}));
		nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(stage.label, fixtures, true));
		nextScorers = updateScorers(nextScorers, fixtures);
		nextAssists = updateAssists(nextAssists, fixtures);
		ids = (stage.twoLegged ? fixtures.filter((fixture) => fixture.tieLeg === 2) : fixtures).map((fixture) => fixture.winnerPlayerId).filter((id) => !!id);
		currentRound += stage.twoLegged ? 2 : 1;
	}
	return {
		bracket: nextBracket,
		scorers: nextScorers,
		assists: nextAssists,
		...championFor(ids, playersById)
	};
}
function updateScorers(existing, fixtures) {
	const rows = /* @__PURE__ */ new Map();
	for (const row of existing ?? []) rows.set(`${row.playerId}|${row.scorer}`, { ...row });
	for (const fixture of fixtures) for (const event of fixture.events ?? []) {
		if (event.ownGoal) continue;
		const playerId = event.team === "home" ? fixture.homePlayerId : fixture.awayPlayerId;
		const playerName = event.team === "home" ? fixture.homeName : fixture.awayName;
		const key = `${playerId}|${event.scorer}`;
		const current = rows.get(key) ?? {
			playerId,
			playerName,
			scorer: event.scorer,
			goals: 0
		};
		current.goals += 1;
		rows.set(key, current);
	}
	return sortMultiplayerScorerRows(Array.from(rows.values())).slice(0, 720);
}
function updateAssists(existing, fixtures) {
	const rows = /* @__PURE__ */ new Map();
	for (const row of existing ?? []) rows.set(`${row.playerId}|${row.scorer}`, { ...row });
	for (const fixture of fixtures) for (const event of fixture.events ?? []) {
		if (!event.assist || event.penalty || event.ownGoal) continue;
		const playerId = event.team === "home" ? fixture.homePlayerId : fixture.awayPlayerId;
		const playerName = event.team === "home" ? fixture.homeName : fixture.awayName;
		const key = `${playerId}|${event.assist}`;
		const current = rows.get(key) ?? {
			playerId,
			playerName,
			scorer: event.assist,
			assists: 0
		};
		current.assists += 1;
		rows.set(key, current);
	}
	return sortMultiplayerAssistRows(Array.from(rows.values())).slice(0, 720);
}
function playerIds(players) {
	return players.map((player) => player.id);
}
function buildLeagueKnockoutRound(room, participants, speed, roundNumber, shape) {
	if (participants.length !== shape.fieldSize) return null;
	const ids = playerIds(participants);
	const playersById = byPlayerId(participants);
	const schedule = leagueKnockoutSchedule(room, participants, shape);
	if (room.current_round < shape.leagueRounds) {
		const fixtures = leagueKnockoutPairings(room, participants, schedule).map((pair, index) => fixtureFor(room, roundNumber, pair, index));
		let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids);
		for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture, room.league, room.engine_version);
		const scorers = updateScorers(room.live_state?.scorers, fixtures);
		const assists = updateAssists(room.live_state?.assists, fixtures);
		const seedOrder = room.current_round === shape.leagueRounds - 1 ? leagueKnockoutSeedOrder(room, participants, shape, schedule, table) : void 0;
		const advancingPlayerIds = seedOrder?.slice(0, shape.qualifiers);
		const eliminatedPlayerIds = advancingPlayerIds ? table.map((row) => row.playerId).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
		const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, "fase classificatória");
		let bracket = room.live_state?.bracket;
		const allOut = !!advancingPlayerIds && allHumansEliminated(advancingPlayerIds, humanIds(participants));
		if (advancingPlayerIds && seedOrder) {
			const firstStageIds = seedOrderPairingIds(advancingPlayerIds, seedOrder);
			bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(shape.qualifiers), firstStageIds, playersById));
		}
		return {
			roundNumber,
			label: `Rodada ${roundNumber}`,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			status: "complete",
			phase: "league",
			speed,
			fixtures,
			readyPlayerIds: [],
			holdMs: multiplayerLiveHoldMs(fixtures),
			advancingPlayerIds,
			eliminatedPlayerIds,
			eliminationLabels,
			humanEliminationPhase: allOut ? "league" : room.live_state?.humanEliminationPhase,
			humanEliminationLabel: allOut ? "fase classificatória" : room.live_state?.humanEliminationLabel,
			allHumansEliminated: allOut || void 0,
			championPlayerId: null,
			championName: null,
			table,
			...schedule?.zones ? { groups: leagueKnockoutZoneGroups(schedule.zones, table) } : {},
			scorers,
			assists,
			bracket,
			duration: maxFixtureDuration(fixtures)
		};
	}
	const stage = leagueKnockoutStage(shape, room.current_round);
	if (!stage) return null;
	const fieldIds = leagueKnockoutFieldIds(room, participants, shape, schedule);
	const field = playersForIds(fieldIds, playersById);
	if (field.length !== fieldIds.length || field.length < 2 || field.length % 2 !== 0) return null;
	const pairs = pairAdjacent(field);
	const fixtures = pairs.map((pair, index) => {
		if (stage.leg === null) return fixtureFor(room, roundNumber, pair, index, {
			knockout: true,
			neutral: false
		});
		const tieId = continentalTieId(room, stage.label, index);
		if (stage.leg === 1) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
			tieId,
			tieLeg: 1
		});
		const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index);
		return firstLeg ? fixtureFor(room, roundNumber, pair, index, {
			tieId,
			tieLeg: 2,
			aggregateFirstLeg: firstLeg
		}) : null;
	}).filter((fixture) => !!fixture);
	if (fixtures.length !== pairs.length) return null;
	const scorers = updateScorers(room.live_state?.scorers, fixtures);
	const assists = updateAssists(room.live_state?.assists, fixtures);
	const decidingRound = stage.leg !== 1;
	const advancingPlayerIds = decidingRound ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id) => !!id) : room.live_state?.advancingPlayerIds ?? [];
	const eliminatedPlayerIds = decidingRound ? fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, stage.label);
	const roundFixtures = stage.leg === 2 ? pairs.flatMap((_, index) => {
		const tieId = continentalTieId(room, stage.label, index);
		return [continentalFirstLegFixture(room, stage.label, tieId, index), bracketFixtureFromLive(fixtures[index])].filter((fixture) => !!fixture);
	}) : fixtures.map(bracketFixtureFromLive);
	let bracket = upsertBracketRound(room.live_state?.bracket, {
		label: stage.label,
		fixtures: roundFixtures
	});
	const tournamentComplete = decidingRound && advancingPlayerIds.length === 1;
	const { championPlayerId, championName } = tournamentComplete ? championFor(advancingPlayerIds, playersById) : {
		championPlayerId: null,
		championName: null
	};
	const humansEliminatedNow = decidingRound && !tournamentComplete && allHumansEliminated(advancingPlayerIds, humanIds(participants));
	const allOut = room.live_state?.allHumansEliminated === true || humansEliminatedNow;
	if (decidingRound && !tournamentComplete) {
		const nextIds = seedOrderPairingIds(advancingPlayerIds, leagueKnockoutSeedOrder(room, participants, shape, schedule, room.live_state?.table));
		bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), nextIds, playersById));
	}
	return {
		roundNumber,
		label: stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: tournamentComplete ? "finished" : "knockout",
		knockoutStageLabel: stage.label,
		knockoutLeg: stage.leg ?? void 0,
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: humansEliminatedNow ? "knockout" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: humansEliminatedNow ? stage.label : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: tournamentComplete || void 0,
		championPlayerId,
		championName,
		table: room.live_state?.table,
		...room.live_state?.groups ? { groups: room.live_state.groups } : {},
		scorers,
		assists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function buildCopaDoBrasilRound(room, participants, speed, roundNumber) {
	if (participants.length !== COPA_DO_BRASIL_FIELD_SIZE) return null;
	const stage = copaDoBrasilStage(room.current_round);
	if (!stage) return null;
	const playersById = byPlayerId(participants);
	const fieldIds = copaDoBrasilFieldIds(room, participants, playersById, stage);
	const field = playersForIds(fieldIds, playersById);
	if (field.length !== fieldIds.length || field.length < 2 || field.length % 2 !== 0) return null;
	const pairs = pairAdjacent(field);
	const fixtures = pairs.map((pair, index) => {
		const tieId = continentalTieId(room, stage.label, index);
		if (!stage.twoLegged) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
			knockout: true,
			neutral: room.current_round === 12
		});
		if (stage.leg === 1) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
			tieId,
			tieLeg: 1
		});
		const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index);
		return firstLeg ? fixtureFor(room, roundNumber, pair, index, {
			tieId,
			tieLeg: 2,
			aggregateFirstLeg: firstLeg
		}) : null;
	}).filter((fixture) => !!fixture);
	if (fixtures.length !== pairs.length) return null;
	let scorers = updateScorers(room.live_state?.scorers, fixtures);
	let assists = updateAssists(room.live_state?.assists, fixtures);
	const decidingRound = !stage.twoLegged || stage.leg === 2;
	const advancingPlayerIds = decidingRound ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id) => !!id) : fieldIds;
	const eliminatedPlayerIds = decidingRound ? fieldIds.filter((id) => !advancingPlayerIds.includes(id)) : void 0;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, stage.label);
	const roundFixtures = stage.leg === 2 ? pairs.flatMap((_, index) => {
		const tieId = continentalTieId(room, stage.label, index);
		return [continentalFirstLegFixture(room, stage.label, tieId, index), bracketFixtureFromLive(fixtures[index])].filter((fixture) => !!fixture);
	}) : fixtures.map(bracketFixtureFromLive);
	let bracket = upsertBracketRound(room.live_state?.bracket, {
		label: stage.label,
		fixtures: roundFixtures
	});
	let tournamentComplete = decidingRound && room.current_round === 12 && advancingPlayerIds.length === 1;
	let { championPlayerId, championName } = tournamentComplete ? championFor(advancingPlayerIds, playersById) : {
		championPlayerId: null,
		championName: null
	};
	const remainingIds = decidingRound ? copaDoBrasilRemainingIds(participants, room.current_round, advancingPlayerIds) : fieldIds;
	const allOut = decidingRound && !tournamentComplete && allHumansEliminated(remainingIds, humanIds(participants));
	let previousScorers;
	let previousAssists;
	if (allOut) {
		const sim = simulateRemainingCopaDoBrasil(room, advancingPlayerIds, participants, playersById, room.current_round + 1, bracket, scorers, assists);
		bracket = sim.bracket;
		scorers = sim.scorers;
		assists = sim.assists;
		previousScorers = room.live_state?.scorers ?? [];
		previousAssists = room.live_state?.assists ?? [];
		championPlayerId = sim.championPlayerId;
		championName = sim.championName;
		tournamentComplete = true;
	}
	return {
		roundNumber,
		label: stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: tournamentComplete ? "finished" : "knockout",
		knockoutStageLabel: stage.label,
		knockoutLeg: stage.leg ?? void 0,
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "knockout" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? stage.label : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: tournamentComplete || void 0,
		championPlayerId,
		championName,
		scorers,
		assists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function buildContinentalKnockoutRound(room, participants, speed, roundNumber) {
	const playersById = byPlayerId(participants);
	const previousAdvancing = room.live_state?.advancingPlayerIds ?? [];
	const knockoutPlayers = continentalKnockoutPlayers(room, playersById);
	if (knockoutPlayers.length < 2 || knockoutPlayers.length % 2 !== 0) return null;
	const label = continentalKnockoutLabel(previousAdvancing.length);
	const leg = continentalKnockoutLeg(room, previousAdvancing.length, label);
	const pairs = pairAdjacent(knockoutPlayers);
	const fixtures = pairs.map((pair, index) => {
		if (leg === 1) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
			tieId: continentalTieId(room, label, index),
			tieLeg: 1
		});
		if (leg === 2) {
			const tieId = continentalTieId(room, label, index);
			const firstLeg = continentalFirstLegFixture(room, label, tieId, index);
			return firstLeg ? fixtureFor(room, roundNumber, pair, index, {
				tieId,
				tieLeg: 2,
				aggregateFirstLeg: firstLeg
			}) : null;
		}
		return fixtureFor(room, roundNumber, pair, index, {
			knockout: true,
			neutral: true
		});
	}).filter((fixture) => !!fixture);
	if (fixtures.length !== pairs.length) return null;
	let scorers = updateScorers(room.live_state?.scorers, fixtures);
	let assists = updateAssists(room.live_state?.assists, fixtures);
	const decidingRound = leg !== 1;
	const fixtureWinners = decidingRound ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id) => !!id) : [];
	const championsPlayoff = playoffKnockoutField(room, previousAdvancing.length);
	const advancingPlayerIds = decidingRound ? championsPlayoff ? knockoutRoundOf16Ids(room, previousAdvancing, fixtureWinners) : fixtureWinners : previousAdvancing;
	const eliminatedPlayerIds = decidingRound ? fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, label);
	const roundFixtures = leg === 2 ? pairs.flatMap((_, index) => {
		const firstLeg = continentalFirstLegFixture(room, label, continentalTieId(room, label, index), index);
		const secondLeg = fixtures[index];
		return [firstLeg, secondLeg ? bracketFixtureFromLive(secondLeg) : null].filter((fixture) => !!fixture);
	}) : fixtures.map(bracketFixtureFromLive);
	let bracket = upsertBracketRound(room.live_state?.bracket, {
		label,
		fixtures: roundFixtures
	});
	const humans = humanIds(participants);
	const allOut = decidingRound && allHumansEliminated(advancingPlayerIds, humans);
	let tournamentComplete = decidingRound && advancingPlayerIds.length === 1;
	let { championPlayerId, championName } = tournamentComplete ? championFor(advancingPlayerIds, playersById) : {
		championPlayerId: null,
		championName: null
	};
	let previousScorers;
	let previousAssists;
	if (!tournamentComplete && allOut) {
		const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
		bracket = sim.bracket;
		scorers = sim.scorers;
		assists = sim.assists;
		previousScorers = room.live_state?.scorers ?? [];
		previousAssists = room.live_state?.assists ?? [];
		championPlayerId = sim.championPlayerId;
		championName = sim.championName;
		tournamentComplete = true;
	} else if (decidingRound && !tournamentComplete) bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), advancingPlayerIds, playersById));
	return {
		roundNumber,
		label: leg ? continentalLegLabel(label, leg) : label,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: tournamentComplete ? "finished" : "knockout",
		knockoutStageLabel: label,
		knockoutLeg: leg ?? void 0,
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "knockout" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? label : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete,
		championPlayerId,
		championName,
		groups: room.live_state?.groups,
		table: room.live_state?.table,
		scorers,
		assists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function buildLibertadoresGroupRound(room, participants, speed, roundNumber) {
	const fieldSize = libertadoresFieldSize(room);
	if (participants.length !== fieldSize || room.current_round >= LIBERTADORES_GROUP_ROUNDS) return null;
	const playersById = byPlayerId(participants);
	const groups = buildLibertadoresGroups(room, participants);
	const fixtures = groupStageFixtures(room, groups, playersById, roundNumber, libertadoresGroupFixtures());
	if (fixtures.length !== groups.length * (LIBERTADORES_GROUP_SIZE / 2)) return null;
	const updatedGroups = applyGroupStageFixtures(groups, fixtures);
	const sudamericana = room.competition === "sudamericana";
	const advancingPlayerIds = room.current_round === LIBERTADORES_GROUP_ROUNDS - 1 ? sudamericana ? sudamericanaQualifiers(updatedGroups) : libertadoresQualifiers(updatedGroups) : void 0;
	if (advancingPlayerIds && advancingPlayerIds.length !== (sudamericana ? fieldSize * 3 / 4 : fieldSize / 2)) return null;
	const eliminatedPlayerIds = advancingPlayerIds ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, "grupos");
	const scorers = updateScorers(room.live_state?.scorers, fixtures);
	const assists = updateAssists(room.live_state?.assists, fixtures);
	let bracket = room.live_state?.bracket;
	let complete = false;
	let allOut = false;
	let championPlayerId = null;
	let championName = null;
	let nextScorers = scorers;
	let nextAssists = assists;
	let previousScorers;
	let previousAssists;
	if (advancingPlayerIds) {
		bracket = upsertBracketRound(bracket, sudamericana ? previewBracketRound("play-off", sudamericanaPlayoffFieldIds(advancingPlayerIds), playersById) : previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), advancingPlayerIds, playersById));
		allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants));
		if (allOut) {
			const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
			bracket = sim.bracket;
			nextScorers = sim.scorers;
			nextAssists = sim.assists;
			previousScorers = room.live_state?.scorers ?? [];
			previousAssists = room.live_state?.assists ?? [];
			championPlayerId = sim.championPlayerId;
			championName = sim.championName;
			complete = true;
		}
	}
	return {
		roundNumber,
		label: `Grupos · ${room.current_round + 1}ª rodada`,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: complete ? "finished" : "groups",
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "groups" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? "grupos" : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: complete || void 0,
		championPlayerId,
		championName,
		groups: updatedGroups,
		scorers: nextScorers,
		assists: nextAssists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function buildSingleRoundRobinGroupRound(room, participants, speed, roundNumber, config) {
	if (participants.length !== config.fieldSize || room.current_round >= config.groupRounds) return null;
	const playersById = byPlayerId(participants);
	const groups = config.buildGroups(room, participants);
	const fixtures = groupStageFixtures(room, groups, playersById, roundNumber, singleRoundRobin(config.groupSize));
	if (fixtures.length !== config.groupCount * (config.groupSize / 2)) return null;
	const updatedGroups = applyGroupStageFixtures(groups, fixtures);
	const advancingPlayerIds = room.current_round === config.groupRounds - 1 ? config.qualifiers(room, updatedGroups, playersById) : void 0;
	if (advancingPlayerIds && advancingPlayerIds.length !== config.qualifierCount) return null;
	const eliminatedPlayerIds = advancingPlayerIds ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, config.eliminationLabel);
	const scorers = updateScorers(room.live_state?.scorers, fixtures);
	const assists = updateAssists(room.live_state?.assists, fixtures);
	let bracket = room.live_state?.bracket;
	let complete = false;
	let allOut = false;
	let championPlayerId = null;
	let championName = null;
	let nextScorers = scorers;
	let nextAssists = assists;
	let previousScorers;
	let previousAssists;
	if (advancingPlayerIds) {
		bracket = appendPreviewBracket(upsertBracketRound(bracket, null), advancingPlayerIds, playersById);
		allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants));
		if (allOut) {
			const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
			bracket = sim.bracket;
			nextScorers = sim.scorers;
			nextAssists = sim.assists;
			previousScorers = room.live_state?.scorers ?? [];
			previousAssists = room.live_state?.assists ?? [];
			championPlayerId = sim.championPlayerId;
			championName = sim.championName;
			complete = true;
		}
	}
	return {
		roundNumber,
		label: `Grupos · ${room.current_round + 1}ª rodada`,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: complete ? "finished" : "groups",
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "groups" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? config.eliminationLabel : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: complete || void 0,
		championPlayerId,
		championName,
		groups: updatedGroups,
		scorers: nextScorers,
		assists: nextAssists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function singleRoundRobinCompetitionConfig(room) {
	if (room.competition === "euro") return {
		fieldSize: EURO_FIELD_SIZE,
		groupCount: EURO_GROUP_COUNT,
		groupSize: EURO_GROUP_SIZE,
		groupRounds: EURO_GROUP_ROUNDS,
		qualifierCount: 16,
		eliminationLabel: "grupos",
		buildGroups: buildEuroGroups,
		qualifiers: (_currentRoom, groups) => euroQualifiers(groups)
	};
	if (room.competition === "copaamerica") return {
		fieldSize: COPA_AMERICA_FIELD_SIZE,
		groupCount: COPA_AMERICA_GROUP_COUNT,
		groupSize: COPA_AMERICA_GROUP_SIZE,
		groupRounds: COPA_AMERICA_GROUP_ROUNDS,
		qualifierCount: 8,
		eliminationLabel: "grupos",
		buildGroups: buildCopaAmericaGroups,
		qualifiers: (_currentRoom, groups) => pairedGroupQualifiers(groups, COPA_AMERICA_GROUP_COUNT)
	};
	if (room.competition === "clubworldcup") return {
		fieldSize: CLUB_WORLD_CUP_FIELD_SIZE,
		groupCount: CLUB_WORLD_CUP_GROUP_COUNT,
		groupSize: CLUB_WORLD_CUP_GROUP_SIZE,
		groupRounds: CLUB_WORLD_CUP_GROUP_ROUNDS,
		qualifierCount: 16,
		eliminationLabel: "grupos",
		buildGroups: buildClubWorldCupGroups,
		qualifiers: (_currentRoom, groups) => pairedGroupQualifiers(groups, CLUB_WORLD_CUP_GROUP_COUNT)
	};
	if (isWorldCupMultiplayerCompetition(room.competition)) return {
		fieldSize: 48,
		groupCount: WORLD_CUP_GROUP_COUNT,
		groupSize: WORLD_CUP_GROUP_SIZE,
		groupRounds: WORLD_CUP_GROUP_ROUNDS,
		qualifierCount: 32,
		eliminationLabel: "groups",
		buildGroups: buildWorldCupGroups,
		qualifiers: worldCupQualifiers
	};
	return null;
}
function weekendBracketIds(room, participants, size = 32) {
	const rng = mulberry32(room.seed);
	if (!room.settings?.weekendSeededHumans || participants.length !== size) return shuffle(playerIds(participants), rng);
	const seeds = [...shuffle(participants.filter((player) => !player.is_cpu), rng), ...shuffle(participants.filter((player) => player.is_cpu), rng)];
	let positions = [1, 2];
	while (positions.length < size) {
		const complement = positions.length * 2 + 1;
		positions = positions.flatMap((seed) => [seed, complement - seed]);
	}
	return positions.map((seed) => seeds[seed - 1].id);
}
function buildMultiplayerLiveRound(room, players, speed = "normal") {
	const participants = confirmedPlayers(players);
	if (participants.length < 2) return null;
	const roundNumber = room.current_round + 1;
	const weekendFormat = weekendRoomFormat(room);
	if (weekendFormat) return buildWeekendRotationRound(room, participants, speed, roundNumber, weekendFormat);
	if (isWeekendKnockoutRoom(room)) {
		if (participants.length !== 32 || room.current_round >= 10 || room.live_state?.tournamentComplete) return null;
		return buildContinentalKnockoutRound(room.current_round === 0 ? {
			...room,
			live_state: {
				...room.live_state,
				advancingPlayerIds: weekendBracketIds(room, participants)
			}
		} : room, participants, speed, roundNumber);
	}
	const leagueKnockout = leagueKnockoutRoomShape(room);
	if (leagueKnockout) return buildLeagueKnockoutRound(room, participants, speed, roundNumber, leagueKnockout);
	if (room.competition === "copadobrasil") return buildCopaDoBrasilRound(room, participants, speed, roundNumber);
	if (isRoundRobinMultiplayerCompetition(room.competition)) {
		if (participants.length % 2 !== 0) return null;
		const scheduleLength = doubleRoundRobin(participants.length).length;
		if (room.current_round >= scheduleLength) return null;
		const fixtures = roundRobinPairings(room, participants).map((pair, index) => fixtureFor(room, roundNumber, pair, index));
		let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(playerIds(participants));
		for (const fixture of fixtures) table = applyFixtureRows(playerIds(participants), table, fixture, room.league, room.engine_version);
		return {
			roundNumber,
			label: `Rodada ${roundNumber}`,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			status: "complete",
			phase: "league",
			speed,
			fixtures,
			readyPlayerIds: [],
			holdMs: multiplayerLiveHoldMs(fixtures),
			table,
			scorers: updateScorers(room.live_state?.scorers, fixtures),
			assists: updateAssists(room.live_state?.assists, fixtures),
			duration: maxFixtureDuration(fixtures)
		};
	}
	if (room.competition === "champions") {
		if (participants.length !== CHAMPIONS_FIELD_SIZE) return null;
		const playersById = byPlayerId(participants);
		const ids = playerIds(participants);
		if (room.current_round < CHAMPIONS_LEAGUE_PHASE_ROUNDS) {
			const fixtures = championsLeaguePairings(room, participants).map((pair, index) => fixtureFor(room, roundNumber, pair, index));
			let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids);
			for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture);
			const scorers = updateScorers(room.live_state?.scorers, fixtures);
			const assists = updateAssists(room.live_state?.assists, fixtures);
			const advancingPlayerIds = room.current_round === CHAMPIONS_LEAGUE_PHASE_ROUNDS - 1 ? championsQualifiers(table, participants) : void 0;
			const eliminatedPlayerIds = advancingPlayerIds ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id)) : void 0;
			const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, "fase de liga");
			let bracket = room.live_state?.bracket;
			let complete = false;
			let allOut = false;
			let championPlayerId = null;
			let championName = null;
			let nextScorers = scorers;
			let nextAssists = assists;
			let previousScorers;
			let previousAssists;
			if (advancingPlayerIds) {
				bracket = upsertBracketRound(bracket, previewBracketRound("play-off", championsPlayoffFieldIds(advancingPlayerIds), playersById));
				allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants));
				if (allOut) {
					const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
					bracket = sim.bracket;
					nextScorers = sim.scorers;
					nextAssists = sim.assists;
					previousScorers = room.live_state?.scorers ?? [];
					previousAssists = room.live_state?.assists ?? [];
					championPlayerId = sim.championPlayerId;
					championName = sim.championName;
					complete = true;
				}
			}
			return {
				roundNumber,
				label: `Fase de liga · ${room.current_round + 1}ª rodada`,
				createdAt: (/* @__PURE__ */ new Date()).toISOString(),
				status: "complete",
				phase: complete ? "finished" : "league",
				speed,
				fixtures,
				readyPlayerIds: [],
				holdMs: multiplayerLiveHoldMs(fixtures),
				advancingPlayerIds,
				eliminatedPlayerIds,
				eliminationLabels,
				humanEliminationPhase: allOut ? "league" : room.live_state?.humanEliminationPhase,
				humanEliminationLabel: allOut ? "fase de liga" : room.live_state?.humanEliminationLabel,
				allHumansEliminated: allOut || void 0,
				tournamentComplete: complete || void 0,
				championPlayerId,
				championName,
				table,
				scorers: nextScorers,
				assists: nextAssists,
				previousScorers,
				previousAssists,
				bracket,
				duration: maxFixtureDuration(fixtures)
			};
		}
		return buildContinentalKnockoutRound(room, participants, speed, roundNumber);
	}
	if (playsLibertadoresFormat(room)) return room.current_round < LIBERTADORES_GROUP_ROUNDS ? buildLibertadoresGroupRound(room, participants, speed, roundNumber) : buildContinentalKnockoutRound(room, participants, speed, roundNumber);
	const groupConfig = singleRoundRobinCompetitionConfig(room);
	if (!groupConfig || participants.length !== groupConfig.fieldSize) return null;
	const playersById = byPlayerId(participants);
	if (room.current_round < groupConfig.groupRounds) return buildSingleRoundRobinGroupRound(room, participants, speed, roundNumber, groupConfig);
	const knockoutPlayers = singleLegKnockoutPlayers(room, playersById);
	if (knockoutPlayers.length < 2 || knockoutPlayers.length % 2 !== 0) return null;
	const fixtures = pairAdjacent(knockoutPlayers).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }));
	const fixtureWinners = fixtures.map((fixture) => fixture.winnerPlayerId).filter((id) => !!id);
	const winnerOrder = isWorldCupMultiplayerCompetition(room.competition) ? FIFA_2026_KNOCKOUT_WINNER_ORDER[knockoutPlayers.length] : void 0;
	const advancingPlayerIds = winnerOrder?.every((index) => !!fixtureWinners[index]) ? winnerOrder.map((index) => fixtureWinners[index]) : fixtureWinners;
	const eliminatedPlayerIds = fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).filter((id) => !advancingPlayerIds.includes(id));
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, worldCupKnockoutLabel(knockoutPlayers.length));
	let bracket = upsertBracketRound(room.live_state?.bracket, resolvedBracketRound(worldCupKnockoutLabel(knockoutPlayers.length), fixtures));
	let scorers = updateScorers(room.live_state?.scorers, fixtures);
	let assists = updateAssists(room.live_state?.assists, fixtures);
	const allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants));
	let tournamentComplete = advancingPlayerIds.length === 1;
	let { championPlayerId, championName } = tournamentComplete ? championFor(advancingPlayerIds, playersById) : {
		championPlayerId: null,
		championName: null
	};
	let previousScorers;
	let previousAssists;
	if (!tournamentComplete && allOut) {
		const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
		bracket = sim.bracket;
		scorers = sim.scorers;
		assists = sim.assists;
		previousScorers = room.live_state?.scorers ?? [];
		previousAssists = room.live_state?.assists ?? [];
		championPlayerId = sim.championPlayerId;
		championName = sim.championName;
		tournamentComplete = true;
	} else if (!tournamentComplete) bracket = appendPreviewBracket(bracket, advancingPlayerIds, playersById);
	return {
		roundNumber,
		label: worldCupKnockoutLabel(knockoutPlayers.length),
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: tournamentComplete ? "finished" : "knockout",
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "knockout" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? worldCupKnockoutLabel(knockoutPlayers.length) : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete,
		championPlayerId,
		championName,
		groups: room.live_state?.groups,
		scorers,
		assists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
var WEEKEND_ROTATION_FIELD_SIZE = 16;
var WEEKEND_ROTATION_GROUP_COUNT = 4;
var WEEKEND_ROTATION_GROUP_SIZE = 4;
var WEEKEND_ROTATION_GROUP_ROUNDS = 3;
var WEEKEND_CHAMPIONS_LEAGUE_ROUNDS = 6;
var WEEKEND_CHAMPIONS_QUALIFIERS = 12;
var WEEKEND_SCHEDULE_SALT = 1465012052;
function weekendRotationStage(format, currentRound) {
	const rounds = WEEKEND_FORMAT_ROUNDS[format];
	if (!Number.isInteger(currentRound) || currentRound < 0 || currentRound >= rounds) return null;
	if (format === "league16") return {
		kind: "league",
		matchday: currentRound
	};
	if (format === "groups16" && currentRound < WEEKEND_ROTATION_GROUP_ROUNDS) return {
		kind: "groups",
		matchday: currentRound
	};
	if (format === "champions16") {
		if (currentRound < WEEKEND_CHAMPIONS_LEAGUE_ROUNDS) return {
			kind: "league",
			matchday: currentRound
		};
		if (currentRound === WEEKEND_CHAMPIONS_LEAGUE_ROUNDS) return { kind: "playoff" };
	}
	const fieldSize = 2 ** (rounds - currentRound);
	return {
		kind: "knockout",
		label: worldCupKnockoutLabel(fieldSize),
		fieldSize
	};
}
function weekendScheduleDraw(room, participants) {
	const rng = mulberry32((room.seed >>> 0 ^ WEEKEND_SCHEDULE_SALT) >>> 0);
	return {
		order: shuffle(participants, rng),
		championsRounds: shuffle(Array.from({ length: participants.length - 1 }, (_, index) => index), rng).slice(0, WEEKEND_CHAMPIONS_LEAGUE_ROUNDS)
	};
}
function weekendLeaguePairings(room, participants, format, matchday) {
	if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE) return [];
	const { order, championsRounds } = weekendScheduleDraw(room, participants);
	const schedule = singleRoundRobin(order.length);
	const roundIndex = format === "champions16" ? championsRounds[matchday] : matchday;
	return ((roundIndex === void 0 ? void 0 : schedule[roundIndex]) ?? []).map((fixture) => [order[fixture.home], order[fixture.away]]);
}
function buildWeekendRotationGroups(room, participants) {
	return buildCompetitionGroups(room, participants, WEEKEND_ROTATION_GROUP_COUNT, WEEKEND_ROTATION_GROUP_SIZE);
}
var WEEKEND_GROUPS_CONFIG = {
	fieldSize: WEEKEND_ROTATION_FIELD_SIZE,
	groupCount: WEEKEND_ROTATION_GROUP_COUNT,
	groupSize: WEEKEND_ROTATION_GROUP_SIZE,
	groupRounds: WEEKEND_ROTATION_GROUP_ROUNDS,
	qualifierCount: WEEKEND_ROTATION_FIELD_SIZE / 2,
	eliminationLabel: "grupos",
	buildGroups: buildWeekendRotationGroups,
	qualifiers: (_room, groups) => libertadoresQualifiers(groups)
};
function weekendChampionsPlayoffIds(ranked) {
	if (ranked.length !== WEEKEND_CHAMPIONS_QUALIFIERS) return [];
	return [
		ranked[4],
		ranked[11],
		ranked[5],
		ranked[10],
		ranked[6],
		ranked[9],
		ranked[7],
		ranked[8]
	];
}
function weekendChampionsQuarterfinalIds(ranked, playoffWinners) {
	const [w512, w611, w710, w89] = playoffWinners;
	if (ranked.length !== WEEKEND_CHAMPIONS_QUALIFIERS || !w512 || !w611 || !w710 || !w89) return [];
	return [
		ranked[0],
		w89,
		ranked[3],
		w512,
		ranked[1],
		w710,
		ranked[2],
		w611
	];
}
function weekendKnockoutFieldIds(room, participants, format, stage) {
	const advancing = room.live_state?.advancingPlayerIds ?? [];
	if (stage.kind === "playoff") return weekendChampionsPlayoffIds(advancing);
	if (stage.kind !== "knockout") return [];
	if (format === "knockout16" && room.current_round === 0) return weekendBracketIds(room, participants, WEEKEND_ROTATION_FIELD_SIZE);
	return advancing.length === stage.fieldSize ? [...advancing] : [];
}
function weekendRotationRoundLabel(room, format) {
	const stage = weekendRotationStage(format, room.current_round);
	if (!stage || room.live_state?.tournamentComplete) return "Campeão definido";
	if (stage.kind === "league") return format === "league16" ? `Rodada ${stage.matchday + 1}` : `Fase de liga · ${stage.matchday + 1}ª rodada`;
	if (stage.kind === "groups") return `Grupos · ${stage.matchday + 1}ª rodada`;
	if (stage.kind === "playoff") return "play-off";
	return stage.label;
}
function buildWeekendLeagueRound(room, participants, speed, roundNumber, format, matchday) {
	const ids = playerIds(participants);
	const playersById = byPlayerId(participants);
	const pairs = weekendLeaguePairings(room, participants, format, matchday);
	if (pairs.length !== WEEKEND_ROTATION_FIELD_SIZE / 2) return null;
	const fixtures = pairs.map((pair, index) => fixtureFor(room, roundNumber, pair, index));
	let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids);
	for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture, room.league, room.engine_version);
	let scorers = updateScorers(room.live_state?.scorers, fixtures);
	let assists = updateAssists(room.live_state?.assists, fixtures);
	const common = {
		roundNumber,
		label: weekendRotationRoundLabel(room, format),
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		table,
		duration: maxFixtureDuration(fixtures)
	};
	if (format === "league16") {
		const complete = matchday === WEEKEND_FORMAT_ROUNDS.league16 - 1;
		return {
			...common,
			phase: complete ? "finished" : "league",
			tournamentComplete: complete || void 0,
			...complete ? championFor([table[0]?.playerId].filter((id) => !!id), playersById) : {
				championPlayerId: null,
				championName: null
			},
			scorers,
			assists
		};
	}
	if (!(matchday === WEEKEND_CHAMPIONS_LEAGUE_ROUNDS - 1)) return {
		...common,
		phase: "league",
		championPlayerId: null,
		championName: null,
		scorers,
		assists,
		bracket: room.live_state?.bracket
	};
	const advancingPlayerIds = table.slice(0, WEEKEND_CHAMPIONS_QUALIFIERS).map((row) => row.playerId);
	const eliminatedPlayerIds = table.slice(WEEKEND_CHAMPIONS_QUALIFIERS).map((row) => row.playerId);
	if (advancingPlayerIds.length !== WEEKEND_CHAMPIONS_QUALIFIERS) return null;
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, "fase de liga");
	let bracket = upsertBracketRound(room.live_state?.bracket, previewBracketRound("play-off", weekendChampionsPlayoffIds(advancingPlayerIds), playersById));
	const allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants));
	let championPlayerId = null;
	let championName = null;
	let previousScorers;
	let previousAssists;
	if (allOut) {
		const sim = simulateWeekendChampionsFromPlayoff(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
		bracket = sim.bracket;
		scorers = sim.scorers;
		assists = sim.assists;
		previousScorers = room.live_state?.scorers ?? [];
		previousAssists = room.live_state?.assists ?? [];
		championPlayerId = sim.championPlayerId;
		championName = sim.championName;
	}
	return {
		...common,
		phase: allOut ? "finished" : "league",
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "league" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? "fase de liga" : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: allOut || void 0,
		championPlayerId,
		championName,
		scorers,
		assists,
		previousScorers,
		previousAssists,
		bracket
	};
}
function simulateWeekendChampionsFromPlayoff(room, ranked, playersById, startRoundNumber, bracket, scorers, assists) {
	const fixtures = pairAdjacent(playersForIds(weekendChampionsPlayoffIds(ranked), playersById)).map((pair, index) => fixtureFor(room, startRoundNumber, pair, index, { knockout: true }));
	const nextBracket = upsertBracketRound(bracket, resolvedBracketRound("play-off", fixtures, true));
	return simulateRemainingSingleLegKnockout(room, weekendChampionsQuarterfinalIds(ranked, fixtures.map((fixture) => fixture.winnerPlayerId)), playersById, startRoundNumber + 1, nextBracket, updateScorers(scorers, fixtures), updateAssists(assists, fixtures));
}
function buildWeekendKnockoutRound(room, participants, speed, roundNumber, format, stage) {
	const playersById = byPlayerId(participants);
	const fieldIds = weekendKnockoutFieldIds(room, participants, format, stage);
	const field = playersForIds(fieldIds, playersById);
	if (field.length < 2 || field.length !== fieldIds.length || field.length % 2 !== 0) return null;
	const label = stage.kind === "playoff" ? "play-off" : stage.label;
	const fixtures = pairAdjacent(field).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }));
	const winners = fixtures.map((fixture) => fixture.winnerPlayerId);
	if (winners.some((id) => !id)) return null;
	const advancingPlayerIds = stage.kind === "playoff" ? weekendChampionsQuarterfinalIds(room.live_state?.advancingPlayerIds ?? [], winners) : winners.filter((id) => !!id);
	if (stage.kind === "playoff" && advancingPlayerIds.length !== WEEKEND_ROTATION_FIELD_SIZE / 2) return null;
	const eliminatedPlayerIds = fieldIds.filter((id) => !advancingPlayerIds.includes(id));
	const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, label);
	let bracket = upsertBracketRound(room.live_state?.bracket, resolvedBracketRound(label, fixtures));
	let scorers = updateScorers(room.live_state?.scorers, fixtures);
	let assists = updateAssists(room.live_state?.assists, fixtures);
	let tournamentComplete = advancingPlayerIds.length === 1;
	let { championPlayerId, championName } = tournamentComplete ? championFor(advancingPlayerIds, playersById) : {
		championPlayerId: null,
		championName: null
	};
	const allOut = !tournamentComplete && allHumansEliminated(advancingPlayerIds, humanIds(participants));
	let previousScorers;
	let previousAssists;
	if (allOut) {
		const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists);
		bracket = sim.bracket;
		scorers = sim.scorers;
		assists = sim.assists;
		previousScorers = room.live_state?.scorers ?? [];
		previousAssists = room.live_state?.assists ?? [];
		championPlayerId = sim.championPlayerId;
		championName = sim.championName;
		tournamentComplete = true;
	} else if (!tournamentComplete) bracket = appendPreviewBracket(bracket, advancingPlayerIds, playersById);
	return {
		roundNumber,
		label,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "complete",
		phase: tournamentComplete ? "finished" : "knockout",
		knockoutStageLabel: label,
		speed,
		fixtures,
		readyPlayerIds: [],
		holdMs: multiplayerLiveHoldMs(fixtures),
		advancingPlayerIds,
		eliminatedPlayerIds,
		eliminationLabels,
		humanEliminationPhase: allOut ? "knockout" : room.live_state?.humanEliminationPhase,
		humanEliminationLabel: allOut ? label : room.live_state?.humanEliminationLabel,
		allHumansEliminated: allOut || void 0,
		tournamentComplete: tournamentComplete || void 0,
		championPlayerId,
		championName,
		groups: room.live_state?.groups,
		table: room.live_state?.table,
		scorers,
		assists,
		previousScorers,
		previousAssists,
		bracket,
		duration: maxFixtureDuration(fixtures)
	};
}
function buildWeekendRotationRound(room, participants, speed, roundNumber, format) {
	if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE || room.live_state?.tournamentComplete) return null;
	const stage = weekendRotationStage(format, room.current_round);
	if (!stage) return null;
	if (stage.kind === "league") return buildWeekendLeagueRound(room, participants, speed, roundNumber, format, stage.matchday);
	if (stage.kind === "groups") return buildSingleRoundRobinGroupRound(room, participants, speed, roundNumber, WEEKEND_GROUPS_CONFIG);
	return buildWeekendKnockoutRound(room, participants, speed, roundNumber, format, stage);
}
//#endregion
//#region supabase/functions/_shared/engineBundle.entry.ts
function buildAuthoritativeMultiplayerLiveRound(room, players, speed = "normal") {
	return buildMultiplayerLiveRound(room, players, speed);
}
function multiplayerPool(pools, room) {
	if (room.competition === "weekend") return combineWeekendPools(weekendPoolRequirementsFor(weekendRoomPoolKind(room)).map(({ league, isCup }) => getReplayPool(pools, league, isCup)));
	return getReplayPool(pools, room.league, room.mode === "copadobrasil" || room.mode === "facup");
}
function buildAuthoritativeMultiplayerAutoDrafts(room, players, pools) {
	return buildCpuAutoDraftsFromPool(room, players, multiplayerPool(pools, room));
}
function verifyMultiplayerDraftTrace(room, player, rawTrace, rawXI, paidEntitled, pools, storedOps) {
	const engineVersion = pools.engineVersion ?? 8;
	if (!isSupportedEngineVersion(engineVersion) || room.engine_version !== void 0 && room.engine_version !== engineVersion) return {
		status: "indeterminate",
		reason: "pool-engine-version"
	};
	if (pools.pool !== void 0 && pools.pool !== "multi" && !pools.pool.startsWith("multi-")) return {
		status: "indeterminate",
		reason: "pool-data-group"
	};
	const trace = sanitizeDraftTraceOps(rawTrace);
	if (!trace) return {
		status: "mismatch",
		reason: "trace-shape"
	};
	if (storedOps !== void 0) {
		const stored = sanitizeDraftTraceOps(storedOps);
		if (stored && stored.length > 0 && !isDraftTraceOpsPrefix(stored, trace)) return {
			status: "mismatch",
			reason: "ops-prefix"
		};
	}
	const formation = FORMATIONS.find((item) => item.id === player.formation_id);
	if (!formation) return {
		status: "mismatch",
		reason: "formation"
	};
	try {
		const budget = rerollBudget(false, paidEntitled);
		const applied = applyDraftTraceOps(startDraft(multiplayerPool(pools, room), formation, mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)), budget.total, room.settings?.stars === true, potPicksFor(room.mode), budget.adGated, engineVersion, room.settings?.catalogRevision), trace, "multiplayer");
		if (!applied.ok) return {
			status: "mismatch",
			reason: applied.reason
		};
		const xi = xiFromDraft(applied.draft);
		if (!Array.isArray(rawXI) || rawXI.length !== xi.length) return {
			status: "mismatch",
			reason: "xi-shape"
		};
		for (let i = 0; i < xi.length; i++) {
			const submitted = rawXI[i];
			if (submitted?.pos !== xi[i].pos || submitted?.name !== xi[i].name || submitted?.overall !== xi[i].overall) return {
				status: "mismatch",
				reason: `xi:${i}`
			};
		}
		return {
			status: "match",
			xi
		};
	} catch (error) {
		if (error instanceof MissingReplayPool) return {
			status: "indeterminate",
			reason: error.message
		};
		return {
			status: "indeterminate",
			reason: `exception:${error instanceof Error ? error.message : String(error)}`
		};
	}
}
function getReplayPool(data, league, isCup) {
	const key = replayPoolKey(league, isCup);
	const pool = data.pools?.[key];
	if (!Array.isArray(pool) || pool.length === 0) throw new MissingReplayPool(key);
	return pool;
}
function replayPoolSource(data) {
	return {
		engineVersion: data.engineVersion ?? 8,
		pool(league, isCup) {
			return getReplayPool(data, league, isCup);
		}
	};
}
async function verifyDailyChallengeReplay(row, rawTrace, options, replayPools) {
	if (!isSupportedEngineVersion(replayPools.engineVersion ?? 8)) return {
		status: "indeterminate",
		reason: "pool-engine-version"
	};
	if (!(replayPools.pool === void 0 || replayPools.pool === row.pool || row.league === "brasileirao2026" && replayPools.pool === "multi-brasileirao2026")) return {
		status: "indeterminate",
		reason: "pool-data-group"
	};
	return verifyDailyChallengeReplay$1(row, rawTrace, options, replayPoolSource(replayPools));
}
//#endregion
export { ENGINE_FINGERPRINT, ENGINE_VERSION, ENGINE_VERSION_STARTS_AT, MULTIPLAYER_ASSIST_ROWS_MAX, MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS, MULTIPLAYER_SCORER_ROWS_MAX, PREVIOUS_ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS, buildAuthoritativeMultiplayerAutoDrafts, buildAuthoritativeMultiplayerLiveRound, challengeDayIndex, engineVersionAt, engineVersionForDailyDay, isDraftTraceOpsPrefix, isSupportedEngineVersion, multiplayerRolloutFingerprintCompatible, sanitizeDraftTraceOps, validateDailyChallengeIdentity, verifyDailyChallengeReplay, verifyMultiplayerDraftTrace };
