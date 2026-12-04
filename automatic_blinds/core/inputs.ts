export type EntityState = {
  state: string;
  attributes?: Record<string, unknown>;
  last_updated?: string;
};

const ON_VALUES = new Set(["on", "true", "home", "open", "detected"]);

export function isStateOn(value: unknown): boolean {
  return value === true ||
    (typeof value === "string" && ON_VALUES.has(value.toLowerCase()));
}

export function createInputs(states: ReadonlyMap<string, EntityState>) {
  return {
    getEntityState: (entityId: string) => states.get(entityId),
    getEntityAttribute: (entityId: string, name: string) => states.get(entityId)?.attributes?.[name],
    getEntityStateValue: (entityId: string) => states.get(entityId)?.state,
    getEntityLastUpdated(entityId: string) {
      const updated = Date.parse(states.get(entityId)?.last_updated ?? "");
      return Number.isFinite(updated) ? updated : undefined;
    },
    getEntityNumberValue(entityId: string) {
      const value = states.get(entityId)?.state;
      const number = Number(value);
      return value !== "" && Number.isFinite(number) ? number : undefined;
    },
  };
}
