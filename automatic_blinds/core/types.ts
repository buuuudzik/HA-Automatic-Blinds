export type BlindConfig = {
  name: string;
  entityId: string;
  travelSeconds?: number;
  veryLoud?: boolean;
  deviceType?: "aqara" | "ble" | string;
  // true: pozycja urządzenia 100 = otwarte, 0 = zamknięte
  positionInversed?: boolean;
  hasDayNightStripes?: boolean;
  useShadeLevels?: boolean;
  appearance?: "roller" | "zebra" | "venetian" | "pleated" | "curtain" | "shutter";
  movement?: "top" | "bottom" | "left" | "right" | "split" | "center";
};

export type SunConfig = {
  azimuthDirection: number; // azymut, w który patrzy okno
  azimuthMinOffset: number; // zakres względem kierunku, np. -45
  azimuthMaxOffset: number; // np. 45
  elevationMin: number;
  elevationMax: number;
};

export type BlindsZone = {
  id: number | string;
  name: string;
  notes?: string;
  enabled?: boolean;
  bedroomDistance?: number;
  behaviour?: "lazy" | "normal" | "fast";
  brightnessMin?: number;
  cloudMax?: number;
  shadeLow?: number;
  shadeMedium?: number;
  shadeHigh?: number;
  temperatureMin?: number;
  windMax?: number;
  outdoor?: boolean;
  veryLoud?: boolean;
  windRetract?: "open" | "closed";
  shadeDelayMinutes?: number;
  isBedroom?: boolean; // w dzień rolety nie otwierają się automatycznie
  logging?: boolean;
  sunConfig?: SunConfig;
  manualPreset?: { name: string; closedness: number; icon?: string };
  solarMap?: { enabled: boolean; windows: { mask: string }[] };
  blinds: BlindConfig[];
};

export type BlindsEntities = {
  enabledStatus?: string; // on = automat włączony
  sunStatus: string;
  temperature?: string;
  dayNightScene: string; // input_boolean przechowujący scenę; on = dzień, off = noc
  daySceneHour?: string; // input_datetime (HH:MM[:SS])
  nightSceneHour?: string;
  weather?: string;
  windSpeed?: string;
};

type SceneMode = "time" | "sun" | "window" | "solarOffset";

export type BlindsSettings = {
  daySceneMode?: SceneMode;
  nightSceneMode?: SceneMode;
  daySceneTime?: string;
  nightSceneTime?: string;
  daySceneEarliest?: string;
  nightSceneEarliest?: string;
  daySceneLatest?: string;
  nightSceneLatest?: string;
  daySceneSolarEvent?: "sunrise" | "sunset";
  nightSceneSolarEvent?: "sunrise" | "sunset";
  daySceneOffsetMinutes?: number;
  nightSceneOffsetMinutes?: number;
  sceneSunElevation?: number;
  nightSunElevation?: number;
  sceneGrouping?: "limited" | "bedroom" | "all";
  sceneMaxConcurrent?: number;
  shadeDirectlyOnDay?: boolean;
  usePorchForShading?: boolean;
  shadeDelayMinutes?: number;
  logging?: boolean; // loguje decyzje skryptu (można nadpisać w strefie)
  // true: korekta słońcem tylko o :00, :15, :30, :45 (domyślnie true); false: co minutę
  sunCorrectionOnlyAtQuarterHours?: boolean;
  notBeforeSun?: boolean; // włącz noc po zachodzie słońca, nie czekając na nightSceneHour
  notAfterSun?: boolean; // włącz dzień po wschodzie słońca, nie czekając na daySceneHour
  minTemp?: number; // słoneczne przesłanianie tylko gdy temperatura >= minTemp
};

export type BlindsConfig = {
  version: string;
  settings: BlindsSettings;
  entities: BlindsEntities;
  zones: BlindsZone[];
  entitiesIndex: Record<string, boolean>;
};

export type BlindCommand = {
  payload: {
    target: { entity_id: string };
    data: { position: number }; // pozycja urządzenia 0-100
  };
};

export type SceneCommand = {
  topic: "command";
  payload: {
    entity_id: string; // dayNightScene
    command: "on" | "off"; // on = dzień
  };
};

export type BlindStatus =
  | "command" // wysłano komendę
  | "in-target" // pozycja zgodna z celem
  | "manual-lock" // ręczna zmiana, nie regulujemy
  | "waiting" // przebieg bez sterowania (np. poza kwadransem, noc), tylko opis
  | "missing-entity" // brak encji w HA
  | "skipped-bedroom"; // sypialnia nie otwiera się w dzień

export type BlindSummary = {
  name: string;
  entityId: string;
  status: BlindStatus;
  position?: number; // pozycja rolety (skala wewnętrzna: 0 = otwarta, 100 = zamknięta)
  target?: number;
  lockedUntil?: string; // ISO, dla manual-lock
  reason: string; // dlaczego roleta jest/nie jest w danym stanie
};

export type ZoneSummary = {
  name: string;
  enabled: boolean;
  shade?: boolean; // czy słońce ma zasłaniać strefę
  sunInWindow?: string; // powód decyzji o przesłanianiu
  reason?: string; // powód braku oceny strefy (np. strefa wyłączona)
  blinds: BlindSummary[];
};

export type BlindsSummary = {
  at: string;
  trigger: "init" | "schedule" | "scene-change";
  result: string; // powód lub rezultat przebiegu
  blockedTransition?: string;
  scene: "day" | "night";
  enabled: boolean;
  sun?: { azimuth?: number; elevation?: number };
  temperature?: number;
  weather?: string;
  quarterHoursOnly: boolean;
  commands: number;
  zones: ZoneSummary[]; // wynik ostatniej pełnej oceny stref
  zonesAt?: string; // kiedy ostatnio oceniano strefy
};
