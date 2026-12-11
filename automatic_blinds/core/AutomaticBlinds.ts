import { sceneDue, sceneTime } from "../web/scene-schedule.js";
import { shadeDelayMinutes } from "../scene-movement.mjs";
import { angleDiff, shadeLevels, solarExposure, solarGeometry } from "../web/solar-grid.js";
import { sunPosition } from "../web/sun-paths.js";
import type {
  BlindCommand,
  BlindConfig,
  BlindsConfig,
  BlindsSummary,
  BlindsZone,
  BlindSummary,
  SceneCommand,
  ZoneSummary,
} from "./types";
import { createInputs, isStateOn, type EntityState } from "./inputs";

export type Command = BlindCommand | SceneCommand;
export type Scene = "day" | "night";

export const isSceneCommand = (command: Command): command is SceneCommand =>
  "topic" in command;

const MINUTE_MS = 60 * 1000;
// Ręcznie przestawiona roleta nie jest regulowana słońcem przez ten czas
export const MANUAL_LOCK_MS = 2 * 60 * MINUTE_MS;
// Okno dopasowania ruchu do komendy, gdy integracja nie udostępnia kontekstu HA
export const COMMAND_SETTLE_MS = 5 * MINUTE_MS;
// Korekta słońcem tylko co kwadrans: :00, :15, :30, :45
export const SUN_CORRECTION_STEP_MINUTES = 15;
// Różnica pozycji (w punktach) traktowana jako zgodna z celem
export const POSITION_TOLERANCE = 5;
const NIGHT_POSITION_TOLERANCE = 1;
// Poniżej tej elewacji słońca sterowanie słońcem nie działa
export const MIN_SUN_ELEVATION = 5;
// Zasłonięcie (0 = otwarta, 100 = zamknięta) przy słońcu w oknie; bez pasków roleta się nie przesłania
export const STRIPES_SHADE_CLOSEDNESS = 95;

const MORNING_UNTIL_MINUTES = 12 * 60;

/** "07:30" / "07:30:00" -> minuty od północy */
export const parseTimeToMinutes = (value: unknown): number | undefined => {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
};

export { angleDiff };

/**
 * Wewnętrznie pozycje to "zamknięcie": 0 = otwarta, 100 = zamknięta.
 * Urządzenie z positionInversed ma skalę odwrotną (100 = otwarta).
 */
export const toDevicePosition = (blind: BlindConfig, closedness: number) => {
  const clamped = Math.max(0, Math.min(100, Math.round(closedness)));
  return blind.positionInversed ? 100 - clamped : clamped;
};

export const fromDevicePosition = (blind: BlindConfig, position: number) =>
  blind.positionInversed ? 100 - position : position;

export type StateStore = {
  get: (key: string) => any;
  set: (key: string, value: any) => void;
};

export const createMemoryStore = (): StateStore => {
  const data: Record<string, any> = {};
  return { get: (key) => data[key], set: (key, value) => (data[key] = value) };
};

export const SUMMARY_KEY = "summary";

type ControlFeature = "enabled" | Scene | "shade";
type ControlScope = Partial<Record<ControlFeature, boolean>> & {
  pause?: { until: number; reason: string };
};
type ControlLocks = {
  global?: ControlScope;
  zones?: ControlScope[];
};
type Gate = { result: string; reason: string };
type SolarLocation = {latitude:number; longitude:number};
type ZoneWeather = {temperature?:number; lux?:number; wind?:number; cloud?:number; condition?:string; lightFor?:(threshold:number) => string};
type SolarDecision = {shade:boolean; reason:string; level?:number; hold?:string};

export class AutomaticBlinds {
  private inputs: ReturnType<typeof createInputs>;

  constructor(
    private config: BlindsConfig,
    private now: () => number = Date.now,
    private store: StateStore = createMemoryStore(),
    states: ReadonlyMap<string, EntityState> = new Map(),
    private clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    private writeLog: (...args: string[]) => void = () => {},
    private locks: ControlLocks = {},
    private manualMoves: Readonly<Record<string, number>> = {},
    private nightRetries: ReadonlySet<string> = new Set(),
    private shadeHolds: ReadonlyMap<string, {until?: number}> = new Map(),
    private porchLight?: string,
    private location?: SolarLocation | null,
    private zoneWeather?: ZoneWeather,
  ) {
    this.inputs = createInputs(states);
  }

  onInit(): Command[] {
    return this.evaluate("init");
  }

  onScheduleEvent(): Command[] {
    return this.evaluate("schedule");
  }

  previewCurrentScene(): Command[] {
    return this.evaluate("schedule",true);
  }

  onSceneChange(scene: Scene): Command[] {
    return this.applyScene(scene);
  }

  isEnabled(): boolean {
    const { enabledStatus } = this.config.entities;
    if (!enabledStatus) return true;
    return isStateOn(this.inputs.getEntityStateValue(enabledStatus));
  }

  private lockGate(scope: ControlScope | undefined, label: "Global" | "Zone", feature: ControlFeature): Gate | undefined {
    if (!scope) return;
    if (scope.enabled === false) return { result: "automation lock", reason: `${label} automation disabled` };
    if (scope.pause && scope.pause.until > this.now()) {
      return {
        result: "timed lock",
        reason: `${label} paused for ${scope.pause.reason} until ${this.time(scope.pause.until)}`,
      };
    }
    if (scope[feature] === false) {
      const action = feature === "shade" ? "solar shading" : `${feature} scene`;
      return { result: "feature lock", reason: `${label} ${action} disabled` };
    }
  }

  /** Aktualna scena zapisana w encji dayNightScene (on = dzień) */
  getScene(): Scene {
    const { dayNightScene } = this.config.entities;
    return isStateOn(this.inputs.getEntityStateValue(dayNightScene)) ? "day" : "night";
  }

  getSceneSwitchCommand(): SceneCommand | undefined {
    const { entities, settings } = this.config;
    const at = this.now();
    const localTime = this.time(at);
    const target = this.getScene() === "day" ? "night" : "day";
    const rawElevation = this.inputs.getEntityAttribute(entities.sunStatus, "elevation");
    const sunState = this.inputs.getEntityStateValue(entities.sunStatus);
    const elevation = sunState === "unavailable" || sunState === "unknown" ||
      rawElevation == null || rawElevation === "" ? undefined : this.getSunValue("elevation");

    if (target === "day" ? settings.daySceneMode : settings.nightSceneMode) {
      const solarClock = {at,location:this.location,timeZone:this.clock.resolvedOptions().timeZone};
      if (!sceneDue(settings,target,localTime,elevation,solarClock)) return undefined;
    } else {
      // Existing installations keep their time helpers and sunrise/sunset options.
      const minutes = parseTimeToMinutes(localTime)!;
      const isDay = target === "day";
      if (isDay !== (minutes < MORNING_UNTIL_MINUTES)) return undefined;
      if ((settings.daySceneMode || settings.nightSceneMode) && sceneTime(target,localTime) === undefined) return undefined;
      const hour = isDay ? entities.daySceneHour : entities.nightSceneHour;
      const start = hour === undefined ? undefined : parseTimeToMinutes(this.inputs.getEntityStateValue(hour));
      const threshold = (isDay ? undefined : settings.nightSunElevation) ?? settings.sceneSunElevation ?? 0;
      const bySun = elevation !== undefined && (isDay
        ? settings.notAfterSun && elevation > threshold
        : settings.notBeforeSun && elevation <= threshold);
      if (!bySun && !(start !== undefined && minutes >= start)) return undefined;
    }

    return {
      topic: "command",
      payload: {
        entity_id: entities.dayNightScene,
        command: target === "day" ? "on" : "off",
      },
    };
  }

  private getSunValue(attribute: "azimuth" | "elevation"): number | undefined {
    const value = Number(
      this.inputs.getEntityAttribute(this.config.entities.sunStatus, attribute),
    );
    return Number.isFinite(value) ? value : undefined;
  }

  /** Do kiedy roleta jest zablokowana po ręcznej zmianie (undefined = brak blokady) */
  getManualLockUntil(blind: BlindConfig, now: number): number | undefined {
    const movedAt = this.manualMoves[blind.entityId];
    return Number.isFinite(movedAt) && movedAt <= now && now - movedAt < MANUAL_LOCK_MS
      ? movedAt + MANUAL_LOCK_MS
      : undefined;
  }

  isManuallyOverridden(blind: BlindConfig, now: number): boolean {
    return this.getManualLockUntil(blind, now) !== undefined;
  }

  private quarterHoursOnly(): boolean {
    return this.config.settings?.sunCorrectionOnlyAtQuarterHours ?? true;
  }

  private isSunCorrectionTime(at = this.now()): boolean {
    if (!this.quarterHoursOnly()) return true;
    return (
      parseTimeToMinutes(this.time(at))! % SUN_CORRECTION_STEP_MINUTES === 0
    );
  }

  private logger(zone?: BlindsZone) {
    const enabled = zone?.logging ?? this.config.settings?.logging;
    const prefix = zone ? `AutomaticBlinds:${zone.name}` : "AutomaticBlinds";
    return (message: string) => {
      if (enabled) this.writeLog(prefix, message);
    };
  }

  private time(ms: number): string {
    return this.clock.format(ms);
  }

  /** Zapisuje podsumowanie w kontekście; zwraca poprzednie */
  private saveSummary(
    trigger: BlindsSummary["trigger"],
    result: string,
    commands: number,
    zones?: ZoneSummary[],
  ): BlindsSummary | undefined {
    const { entities } = this.config;
    const previous: BlindsSummary | undefined = this.store.get(SUMMARY_KEY);
    const now = this.now();
    const temperature = entities.temperature
      ? this.inputs.getEntityNumberValue(entities.temperature)
      : undefined;
    const summary: BlindsSummary = {
      at: new Date(now).toISOString(),
      trigger,
      result,
      scene: this.getScene(),
      enabled: this.isEnabled(),
      sun: {
        azimuth: this.getSunValue("azimuth"),
        elevation: this.getSunValue("elevation"),
      },
      temperature,
      weather: entities.weather
        ? this.inputs.getEntityStateValue(entities.weather)
        : undefined,
      quarterHoursOnly: this.quarterHoursOnly(),
      commands,
      zones: zones ?? previous?.zones ?? [],
      zonesAt: zones ? new Date(now).toISOString() : previous?.zonesAt,
    };
    this.store.set(SUMMARY_KEY, summary);
    return previous;
  }

  /** Jedna linia na przebieg; pomijana, gdy powód się nie zmienił, a nic nie wysłano */
  private logSummary(summary: BlindsSummary, previous?: BlindsSummary) {
    if (
      previous?.result === summary.result &&
      summary.commands === 0 &&
      summary.result !== "evaluated"
    ) {
      return;
    }
    const sun = summary.sun;
    this.logger()(
      `[${summary.trigger}] ${summary.result}; scene=${summary.scene}` +
        `; sun az=${sun?.azimuth ?? "?"} el=${sun?.elevation ?? "?"}` +
        `; temp=${summary.temperature ?? "?"}; weather=${summary.weather ?? "?"}` +
        `; commands=${summary.commands}`,
    );
  }

  private logZone(zone: BlindsZone, summary: ZoneSummary) {
    const log = this.logger(zone);
    log(summary.reason ?? summary.sunInWindow ?? "zone");
    summary.blinds.forEach((b) => {
      const move =
        b.status === "command"
          ? `${b.position ?? "?"} -> ${b.target}`
          : `position ${b.position ?? "?"}`;
      log(`${b.name}: ${b.status} (${move}) - ${b.reason}`);
    });
  }

  directDayShade(zone: BlindsZone, index: number, sceneStartedAt: number, blind: BlindConfig) {
    const {settings} = this.config;
    const minElevation = blind.useShadeLevels ? 0 : MIN_SUN_ELEVATION;
    if ((!blind.useShadeLevels && !blind.hasDayNightStripes) || !settings.shadeDirectlyOnDay ||
        shadeDelayMinutes(zone, settings) !== 0 || this.getSunGate(sceneStartedAt) ||
        this.sunElevationGate(minElevation) || this.lockGate(this.locks.zones?.[index],"Zone","shade")) return;
    const decision = this.shadeDecision(zone,minElevation);
    const target = this.solarTarget(zone,blind,decision);
    if (target > 0 && !decision.hold && this.supportsSolarTarget(blind,target)) return {target,reason:decision.reason};
  }

  private supportsSolarTarget(blind: BlindConfig, target: number): boolean {
    const features = this.inputs.getEntityAttribute(blind.entityId, "supported_features");
    return typeof features !== "number" || Boolean(features & (4 | (target === 0 ? 1 : target === 100 ? 2 : 0)));
  }

  private solarTarget(zone: BlindsZone, blind: BlindConfig, decision: SolarDecision) {
    if (!decision.shade) return 0;
    if (blind.useShadeLevels) return shadeLevels(zone)[decision.level ?? 0];
    return blind.hasDayNightStripes ? STRIPES_SHADE_CLOSEDNESS : 0;
  }

  /** Zmiana sceny: wszystkie rolety są ustawiane wprost (dzień = otwarte, noc = zamknięte) */
  private applyScene(scene: Scene): Command[] {
    const globalGate = !this.isEnabled()
      ? {result:"disabled",reason:"Home Assistant automation switch disabled"}
      : this.lockGate(this.locks.global,"Global",scene);

    const closedness = scene === "day" ? 0 : 100;
    const commands: Command[] = [];
    const zones: ZoneSummary[] = [];
    const now = this.now();

    this.config.zones.forEach((zone,index) => {
      const zoneSummary: ZoneSummary = {
        name: zone.name,
        enabled: zone.enabled !== false,
        blinds: [],
      };
      zones.push(zoneSummary);
      if (zone.enabled === false) {
        zoneSummary.reason = "zone disabled (enabled: false)";
        return;
      }

      const gate = globalGate ?? this.lockGate(this.locks.zones?.[index],"Zone",scene);
      if (gate) {
        zoneSummary.reason = gate.reason;
        zoneSummary.blinds = zone.blinds.map(blind => ({
          name:blind.name, entityId:blind.entityId, status:"waiting",
          position:this.getPosition(blind), target:closedness, reason:gate.reason,
        }));
        return;
      }

      zone.blinds.forEach((blind) => {
        const position = this.getPosition(blind);
        // Sypialnia nie otwiera się automatycznie w dzień
        if (zone.isBedroom && scene === "day") {
          zoneSummary.blinds.push({
            name: blind.name,
            entityId: blind.entityId,
            status: "skipped-bedroom",
            position,
            reason:
              "bedroom: blinds stay closed when the day scene starts",
          });
          return;
        }
        const lockUntil = this.getManualLockUntil(blind, now);
        if (scene === "night" && lockUntil !== undefined) {
          zoneSummary.blinds.push(this.nightBlind(blind,now,"Night scene: target is fully closed",false).summary);
          return;
        }
        const shade = scene === "day" ? this.directDayShade(zone,index,now,blind) : undefined;
        const target = shade?.target ?? closedness;
        commands.push(this.positionCommand(blind, target));
        zoneSummary.blinds.push({
          name: blind.name,
          entityId: blind.entityId,
          status: "command",
          position,
          target,
          reason:
            (shade ? `Day scene: direct shading · ${shade.reason}` :
            `scene changed to ${scene === "day" ? "day" : "night"} - ` +
            `${scene === "day" ? "opening" : "closing"}`) +
            (lockUntil !== undefined
              ? ` (overriding manual change, locked until ${this.time(lockUntil)})`
              : ""),
          ...(lockUntil !== undefined
            ? { lockedUntil: new Date(lockUntil).toISOString() }
            : {}),
        });
      });
    });

    const previous = this.saveSummary(
      "scene-change",
      globalGate?.reason ?? `scene -> ${scene}`,
      commands.length,
      zones,
    );
    this.logSummary(this.store.get(SUMMARY_KEY), previous);
    this.config.zones.forEach((zone, i) => {
      if (zones[i].enabled) this.logZone(zone, zones[i]);
    });
    return commands;
  }

  private getPosition(blind: BlindConfig): number | undefined {
    const raw = this.inputs.getEntityAttribute(blind.entityId, "current_position");
    const position = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
      ? Number(raw) : undefined;
    if (position !== undefined && Number.isFinite(position)) return fromDevicePosition(blind, position);
    return this.inputs.getEntityStateValue(blind.entityId) === "closed" ? 100 : undefined;
  }

  /** Powód, dla którego korekta słońcem nie może teraz zmieniać rolet (undefined = może) */
  private getSunGate(at = this.now(), ignoreCadence = false): Gate | undefined {
    if (!this.isEnabled()) {
      return { result: "disabled", reason: "automation disabled" };
    }
    if (this.getScene() !== "day") {
      return {
        result: "night scene - no sun correction",
        reason: "night scene: solar correction paused",
      };
    }

    const lock = this.lockGate(this.locks.global,"Global","shade");
    if (lock) return lock;
    if (!ignoreCadence && !this.isSunCorrectionTime(at)) {
      return {
        result: "waiting for quarter hour",
        reason: "solar correction only at :00, :15, :30, :45",
      };
    }

    return undefined;
  }

  private sunElevationGate(minimum: number): Gate | undefined {
    const elevation = this.getSunValue("elevation");
    if (elevation === undefined || elevation < minimum) {
      return {
        result: `sun too low (el=${elevation ?? "?"} < ${minimum})`,
        reason: `sun too low (${elevation ?? "?"}° < ${minimum}°) - solar correction paused`,
      };
    }
  }

  private evaluate(trigger: "init" | "schedule", preview = false): Command[] {
    const candidate = !preview && this.isEnabled() ? this.getSceneSwitchCommand() : undefined;
    const target = candidate?.payload.command === "on" ? "day" : "night";
    const transitionLock = candidate && this.lockGate(this.locks.global,"Global",target);
    const switchCommand = transitionLock ? undefined : candidate;
    const sceneGate = switchCommand
      ? {
          result: `switching scene -> ${switchCommand.payload.command}`,
          reason: `switching scene to ${switchCommand.payload.command === "on" ? "day" : "night"} - blinds move after the scene changes`,
        }
      : undefined;
    const gate = sceneGate ?? this.getSunGate(this.now(),preview);
    const lowSun = this.sunElevationGate(MIN_SUN_ELEVATION);
    const belowHorizon = this.sunElevationGate(0);
    const night = this.getScene() === "night" || switchCommand?.payload.command === "off";

    const now = this.now();
    const commands: Command[] = [];
    const zones: ZoneSummary[] = [];

    this.config.zones.forEach((zone,index) => {
      const zoneSummary: ZoneSummary = {
        name: zone.name,
        enabled: zone.enabled !== false,
        blinds: [],
      };
      zones.push(zoneSummary);
      if (zone.enabled === false) {
        zoneSummary.reason = "zone disabled (enabled: false)";
        return;
      }

      if (night) {
        const nightGate = !this.isEnabled()
          ? {result:"disabled",reason:"Home Assistant automation switch disabled"}
          : this.lockGate(this.locks.global,"Global","night") ?? this.lockGate(this.locks.zones?.[index],"Zone","night");
        const reason = sceneGate?.reason ?? nightGate?.reason ?? "Night scene: target is fully closed";
        zoneSummary.reason = reason;
        for (const blind of zone.blinds) {
          const report = this.nightBlind(blind, now, reason, !switchCommand && !nightGate);
          zoneSummary.blinds.push(report.summary);
          if (report.command) commands.push(report.command);
        }
        return;
      }

      const hold = this.shadeHolds.get(String(zone.id));
      const holdGate = hold ? {result:"waiting",reason:hold.until ?
        "Waiting after the day scene" : "Waiting for the day scene to finish"} : undefined;
      const legacy = this.shadeDecision(zone,MIN_SUN_ELEVATION);
      const usesLevels = zone.blinds.some(blind => blind.useShadeLevels);
      const zonal = usesLevels ? this.shadeDecision(zone,0) : legacy;
      const baseZoneGate = this.lockGate(this.locks.zones?.[index],"Zone","shade") ?? holdGate ?? gate;
      const reportGate = baseZoneGate ?? (usesLevels ? belowHorizon : lowSun);
      zoneSummary.shade = zonal.shade;
      zoneSummary.sunInWindow = zonal.reason;
      if (reportGate || zonal.hold) zoneSummary.reason = reportGate?.reason ?? zonal.hold;

      zone.blinds.forEach((blind) => {
        const decision = blind.useShadeLevels ? zonal : legacy;
        const earlierGate = baseZoneGate ?? (blind.useShadeLevels ? belowHorizon : lowSun);
        const zoneGate = earlierGate ?? (decision.hold ? {result:"waiting",reason:decision.hold} : undefined);
        const result = this.sunCommand(zone,blind,decision,now);
        if (!zoneGate) {
          zoneSummary.blinds.push(result.summary);
          if (result.command) {
            commands.push(result.command);
          }
          return;
        }

        // Przebieg bez sterowania: opisujemy stan rolety i czego by chciał automat
        const { summary } = result;
        if (
          summary.status === "manual-lock" ||
          summary.status === "missing-entity"
        ) {
          zoneSummary.blinds.push({
            ...summary,
            reason: `${summary.reason} [${zoneGate.reason}]`,
          });
          return;
        }
        const wouldDo =
          summary.status === "command"
            ? `automation would target ${summary.target}%`
            : "position within tolerance";
        zoneSummary.blinds.push({
          ...summary,
          status: "waiting",
          reason: !earlierGate ? zoneGate.reason : `${zoneGate.reason}; ${wouldDo} (${decision.reason})`,
        });
      });
    });

    const finalCommands: Command[] = switchCommand ? [switchCommand] : commands;
    const elevationGate = this.config.zones.some(zone => zone.blinds.some(blind => blind.useShadeLevels)) ? belowHorizon : lowSun;
    const result = night && commands.length ? "retrying night scene" : (gate ?? elevationGate)?.result ?? "evaluated";
    const previous = this.saveSummary(
      trigger,
      result,
      finalCommands.length,
      zones,
    );
    if (transitionLock) this.store.get(SUMMARY_KEY).blockedTransition = transitionLock.reason;
    this.logSummary(this.store.get(SUMMARY_KEY), previous);
    if (!gate) {
      this.config.zones.forEach((zone, i) => {
        if (zones[i].enabled) this.logZone(zone, zones[i]);
      });
    }
    return finalCommands;
  }

  private nightBlind(blind: BlindConfig, now: number, reason: string, mayRetry: boolean):
    { command?: BlindCommand; summary: BlindSummary } {
    const position = this.getPosition(blind);
    const base = {name:blind.name, entityId:blind.entityId, position, target:100};
    const state = this.inputs.getEntityStateValue(blind.entityId);
    if (!state || state === "unknown" || state === "unavailable") {
      return {summary:{...base,status:"missing-entity",reason:"Blind unavailable in Home Assistant"}};
    }
    const lockedUntil = this.getManualLockUntil(blind,now);
    if (lockedUntil !== undefined) {
      return {summary:{...base,status:"manual-lock",lockedUntil:new Date(lockedUntil).toISOString(),
        reason:`External movement: locked until ${this.time(lockedUntil)}`}};
    }
    if (position !== undefined && position >= 100 - NIGHT_POSITION_TOLERANCE) {
      return {summary:{...base,status:"in-target",reason}};
    }
    if (mayRetry && this.nightRetries.has(blind.entityId) && !["opening","closing"].includes(String(state))) {
      return {command:this.positionCommand(blind,100),
        summary:{...base,status:"command",reason:"Retrying night scene: blind has not reached the closed position"}};
    }
    return {summary:{...base,status:"waiting",reason:
      reason === "Night scene: target is fully closed" && (position !== undefined || state === "open")
        ? "Night scene: blind is not fully closed" : reason}};
  }

  private sunCommand(
    zone: BlindsZone,
    blind: BlindConfig,
    decision: SolarDecision,
    now: number,
  ): { command?: BlindCommand; summary: BlindSummary } {
    const base = { name: blind.name, entityId: blind.entityId };
    if (!this.inputs.getEntityState(blind.entityId)) {
      return {
        summary: {
          ...base,
          status: "missing-entity",
          reason: "blind entity missing from Home Assistant",
        },
      };
    }

    const current = this.getPosition(blind);
    const { shade } = decision;
    const target = this.solarTarget(zone,blind,decision);
    const tolerance = blind.useShadeLevels && target === 100 ? NIGHT_POSITION_TOLERANCE : POSITION_TOLERANCE;
    // Powód wybranego celu: dlaczego roleta ma być w tej pozycji
    const targetReason = !shade
      ? `target ${target}% (open): ${decision.reason}`
      : blind.hasDayNightStripes || blind.useShadeLevels
        ? `target ${target}%: ${decision.reason}`
        : `target ${target}% (open): ${decision.reason}, blind has no day/night stripes`;

    const lockUntil = this.getManualLockUntil(blind, now);
    if (lockUntil !== undefined) {
      const changedAt = lockUntil - MANUAL_LOCK_MS;
      return {
        summary: {
          ...base,
          status: "manual-lock",
          position: current,
          target,
          lockedUntil: new Date(lockUntil).toISOString(),
          reason:
            `external movement at ${this.time(changedAt)} - locked until ${this.time(lockUntil)}` +
            (current !== undefined &&
            Math.abs(current - target) > POSITION_TOLERANCE
              ? `; automation would target ${target}% (${decision.reason})`
              : ""),
        },
      };
    }

    if (blind.useShadeLevels && !this.supportsSolarTarget(blind,target)) {
      return {summary:{...base,status:"waiting",position:current,target,reason:"shadePositionUnsupported"}};
    }

    if (
      current !== undefined &&
      Math.abs(current - target) <= tolerance
    ) {
      return {
        summary: {
          ...base,
          status: "in-target",
          position: current,
          target,
          reason: `position within tolerance (±${tolerance}): ${targetReason}`,
        },
      };
    }

    return {
      command: this.positionCommand(blind, target),
      summary: {
        ...base,
        status: "command",
        position: current,
        target,
        reason: `${targetReason}; position ${current ?? "unknown"}`,
      },
    };
  }

  private shadingWeatherGate(zone: BlindsZone): string | undefined {
    const {entities,settings} = this.config;
    if (zone.temperatureMin !== undefined) {
      const temperature = this.zoneWeather?.temperature;
      if (temperature === undefined) return "zoneTemperatureMissing";
      if (temperature < zone.temperatureMin) return "zoneTemperatureBelow";
    } else if (settings.minTemp !== undefined) {
      const temp = this.zoneWeather?.temperature ?? (entities.temperature
        ? this.inputs.getEntityNumberValue(entities.temperature)
        : undefined);
      if (temp === undefined)
        return "temperature unavailable";
      if (temp < settings.minTemp) {
        return `too cold (${temp}° < ${settings.minTemp}°)`;
      }
    }

    if (zone.cloudMax !== undefined) {
      const cloud = this.zoneWeather?.cloud;
      if (cloud === undefined) return "cloudMissing";
      if (cloud > zone.cloudMax) return "cloudAbove";
    }
    if (zone.windMax !== undefined && this.zoneWeather?.wind !== undefined && this.zoneWeather.wind >= zone.windMax) {
      return "zoneWindAbove";
    }
    if (["rainy","pouring","lightning-rainy"].includes(this.zoneWeather?.condition ??
        (entities.weather ? this.inputs.getEntityStateValue(entities.weather) ?? "" : ""))) {
      return "rain detected";
    }
  }

  private shadeDecision(zone: BlindsZone, minElevation: number): SolarDecision {
    const lux = this.zoneWeather?.lux;
    const porchLight = zone.brightnessMin === undefined ? this.porchLight :
      this.zoneWeather?.lightFor?.(zone.brightnessMin);
    if (porchLight === "variable" || porchLight === "settling") {
      return {shade:false,reason:"weatherLightHold",hold:"weatherLightHold"};
    }
    if (zone.brightnessMin !== undefined && lux === undefined) {
      return {shade:false,reason:"zoneBrightnessMissing",hold:"zoneBrightnessMissing"};
    }
    if (porchLight === "dim" || (zone.brightnessMin !== undefined && lux !== undefined && lux < zone.brightnessMin)) {
      return {shade:false,reason:zone.brightnessMin === undefined ? "weatherDim" : "zoneBrightnessBelow"};
    }
    const geometry = solarGeometry(zone);
    if (!geometry) return {shade:false,reason:"no solar settings"};
    const azimuth = this.getSunValue("azimuth");
    const elevation = this.getSunValue("elevation");
    if (azimuth === undefined || elevation === undefined) return {shade:false,reason:"sun position unavailable"};

    const exposure = solarExposure(geometry,azimuth,elevation);
    const decision = {...exposure,shade:exposure.level > 0};
    const weatherGate = this.shadingWeatherGate(zone);
    if (weatherGate) {
      if (!decision.shade) return decision;
      return {shade:false,reason:weatherGate,...(["zoneTemperatureMissing","cloudMissing"].includes(weatherGate) ? {hold:weatherGate} : {})};
    }
    const minutes = zone.behaviour === "lazy" ? 30 : zone.behaviour === "normal" ? 15 : 0;
    if (!minutes || !this.location) return decision;

    const {latitude,longitude} = this.location;
    const now = this.now();
    const calculated = sunPosition(latitude,longitude,now);
    // Anchor the calculated path to the live Home Assistant reading.
    const deltaAzimuth = angleDiff(azimuth,calculated.azimuth);
    const deltaElevation = elevation - calculated.elevation;
    for (let minute = 1; minute <= minutes; minute++) {
      const next = sunPosition(latitude,longitude,now + minute * MINUTE_MS);
      const futureElevation = next.elevation + deltaElevation;
      const futureShade = futureElevation >= minElevation &&
        solarExposure(geometry,next.azimuth + deltaAzimuth,futureElevation).level > 0;
      if (futureShade !== decision.shade) {
        return {...decision,hold:`solarBrief${decision.shade ? "Shade" : "Gap"}${minutes}`};
      }
    }
    return decision;
  }

  private positionCommand(
    blind: BlindConfig,
    closedness: number,
  ): BlindCommand {
    return {
      payload: {
        target: { entity_id: blind.entityId },
        data: { position: toDevicePosition(blind, closedness) },
      },
    };
  }
}
