import {
  BasePart,
  BoolValue,
  Humanoid,
  IntValue,
  RBXInstance,
  StringValue,
} from "../runtime/instance";
import { Color3, Vector3 } from "../runtime/datatypes";
interface Props {
  instance: RBXInstance | null;
  onChange: () => void;
}
export function PropertiesPanel({ instance, onChange }: Props) {
  const change = (fn: () => void) => {
    fn();
    onChange();
  };
  const numeric = (
    label: string,
    value: number,
    set: (n: number) => void,
    min?: number,
    max?: number,
  ) => (
    <label className="property-row" key={label}>
      <span>{label}</span>
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step="any"
        value={value}
        onChange={(e) => {
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n))
            change(() =>
              set(Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n))),
            );
        }}
      />
    </label>
  );
  const bool = (label: string, value: boolean, set: (v: boolean) => void) => (
    <label className="property-row" key={label}>
      <span>{label}</span>
      <input
        aria-label={label}
        type="checkbox"
        checked={value}
        onChange={(e) => change(() => set(e.target.checked))}
      />
    </label>
  );
  const vector = (key: "Position" | "Size", part: BasePart) => (
    <fieldset>
      <legend>{key}</legend>
      <div className="vector-inputs">
        {(["X", "Y", "Z"] as const).map((axis) => (
          <label key={axis}>
            <span>{axis}</span>
            <input
              aria-label={`${key} ${axis}`}
              type="number"
              step="0.1"
              min={key === "Size" ? 0.05 : undefined}
              value={Number(part[key][axis].toFixed(3))}
              onChange={(e) => {
                const n = e.target.valueAsNumber;
                if (!Number.isFinite(n)) return;
                const v = part[key];
                change(() => {
                  part[key] = new Vector3(
                    axis === "X"
                      ? key === "Size"
                        ? Math.max(0.05, n)
                        : n
                      : v.X,
                    axis === "Y"
                      ? key === "Size"
                        ? Math.max(0.05, n)
                        : n
                      : v.Y,
                    axis === "Z"
                      ? key === "Size"
                        ? Math.max(0.05, n)
                        : n
                      : v.Z,
                  );
                });
              }}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <aside className="inspector">
      <div className="panel-title">PROPERTIES</div>
      {!instance ? (
        <p className="inspector-empty">
          Pilih objek di Explorer atau viewport untuk mengedit propertinya.
        </p>
      ) : (
        <div className="properties-content">
          <div className="inspector-name">
            {instance.Name}
            <small>{instance.ClassName}</small>
          </div>
          <label className="property-row">
            <span>Name</span>
            <input
              aria-label="Name"
              value={instance.Name}
              onChange={(e) =>
                change(() => {
                  instance.Name = e.target.value;
                })
              }
            />
          </label>
          <div className="property-row">
            <span>Parent</span>
            <small>{instance.Parent?.Name ?? "—"}</small>
          </div>
          {instance instanceof BasePart && (
            <>
              {vector("Position", instance)}
              {vector("Size", instance)}
              <label className="property-row">
                <span>Color</span>
                <input
                  aria-label="Color"
                  type="color"
                  value={instance.Color.toHex()}
                  onChange={(e) =>
                    change(() => {
                      instance.Color = Color3.fromHex(e.target.value);
                    })
                  }
                />
              </label>
              <label className="property-row">
                <span>Transparency</span>
                <input
                  aria-label="Transparency"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={instance.Transparency}
                  onChange={(e) =>
                    change(() => {
                      instance.Transparency = Number(e.target.value);
                    })
                  }
                />
                <small>{instance.Transparency.toFixed(2)}</small>
              </label>
              {bool("Anchored", instance.Anchored, (v) => {
                instance.Anchored = v;
              })}
              {bool("CanCollide", instance.CanCollide, (v) => {
                instance.CanCollide = v;
              })}
            </>
          )}
          {instance instanceof IntValue &&
            numeric("Value", instance.Value, (v) => {
              instance.Value = v;
            })}
          {instance instanceof StringValue && (
            <label className="property-row">
              <span>Value</span>
              <input
                aria-label="Value"
                value={instance.Value}
                onChange={(e) =>
                  change(() => {
                    instance.Value = e.target.value;
                  })
                }
              />
            </label>
          )}
          {instance instanceof BoolValue &&
            bool("Value", instance.Value, (v) => {
              instance.Value = v;
            })}
          {instance instanceof Humanoid && (
            <>
              {numeric(
                "Health",
                instance.Health,
                (v) => {
                  instance.Health = v;
                },
                0,
                instance.MaxHealth,
              )}
              {numeric(
                "WalkSpeed",
                instance.WalkSpeed,
                (v) => {
                  instance.WalkSpeed = v;
                },
                0,
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
