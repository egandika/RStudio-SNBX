import {
  CFrame,
  Color3,
  Enum,
  EnumItem,
  UDim2,
  Vector3,
} from "../runtime/datatypes";
import {
  DataModel,
  Instance,
  RBXInstance,
  isKnownClass,
} from "../runtime/instance";
export type Encoded =
  | null
  | boolean
  | number
  | string
  | Encoded[]
  | { [key: string]: Encoded };
export interface SerializedNode {
  id: string;
  className: string;
  properties: Record<string, Encoded>;
  attributes: Record<string, Encoded>;
  children: SerializedNode[];
}
export interface ProjectDocument {
  version: 1;
  savedAt: number;
  root: SerializedNode;
}
export function writableProperties(instance: RBXInstance): string[] {
  const keys = new Set<string>();
  for (
    let proto = Object.getPrototypeOf(instance);
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  )
    for (const [key, d] of Object.entries(
      Object.getOwnPropertyDescriptors(proto),
    ))
      if (d.get && d.set && key !== "Parent") keys.add(key);
  return [...keys].sort(
    (a, b) => Number(b === "MaxHealth") - Number(a === "MaxHealth"),
  );
}
export function encodeValue(
  value: unknown,
  reference: (instance: RBXInstance) => Encoded,
  seen = new Set<object>(),
): Encoded {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("Cannot serialize non-finite numbers");
    return value;
  }
  if (value instanceof RBXInstance)
    return { $type: "Instance", ref: reference(value) };
  if (value instanceof Vector3)
    return { $type: "Vector3", x: value.X, y: value.Y, z: value.Z };
  if (value instanceof CFrame)
    return {
      $type: "CFrame",
      position: encodeValue(value.Position, reference),
      rotation: encodeValue(value.Rotation, reference),
    };
  if (value instanceof Color3)
    return { $type: "Color3", r: value.R, g: value.G, b: value.B };
  if (value instanceof UDim2)
    return {
      $type: "UDim2",
      sx: value.X.Scale,
      ox: value.X.Offset,
      sy: value.Y.Scale,
      oy: value.Y.Offset,
    };
  if (value instanceof EnumItem)
    return { $type: "Enum", enum: value.EnumType.Name, name: value.Name };
  if (typeof value !== "object")
    throw new Error("Unsupported serialized value");
  if (seen.has(value)) throw new Error("Cyclic table cannot be serialized");
  seen.add(value);
  let result: Encoded;
  if (Array.isArray(value))
    result = {
      $type: "Array",
      items: value.map((v) => encodeValue(v, reference, seen)),
    };
  else
    result = {
      $type: "Table",
      entries: Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          k,
          encodeValue(v, reference, seen),
        ]),
      ),
    };
  seen.delete(value);
  return result;
}
export function decodeValue(
  value: Encoded,
  reference: (ref: Encoded) => RBXInstance | null,
): any {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) throw new Error("Invalid tagged value");
  const number = (key: string) => {
    const n = value[key];
    if (typeof n !== "number" || !Number.isFinite(n))
      throw new Error("Invalid numeric value");
    return n;
  };
  switch (value.$type) {
    case "Instance":
      return reference(value.ref);
    case "Vector3":
      return new Vector3(number("x"), number("y"), number("z"));
    case "CFrame":
      return new CFrame(
        decodeValue(value.position, reference),
        decodeValue(value.rotation, reference),
      );
    case "Color3":
      return new Color3(number("r"), number("g"), number("b"));
    case "UDim2":
      return new UDim2(number("sx"), number("ox"), number("sy"), number("oy"));
    case "Enum": {
      const type = Enum[value.enum as keyof typeof Enum];
      const item = type?.GetItem(String(value.name));
      if (!(item instanceof EnumItem)) throw new Error("Invalid Enum item");
      return item;
    }
    case "Array":
      if (!Array.isArray(value.items)) throw new Error("Invalid array");
      return value.items.map((v) => decodeValue(v, reference));
    case "Table": {
      if (
        !value.entries ||
        typeof value.entries !== "object" ||
        Array.isArray(value.entries)
      )
        throw new Error("Invalid table");
      return Object.fromEntries(
        Object.entries(value.entries).map(([k, v]) => [
          k,
          decodeValue(v, reference),
        ]),
      );
    }
    default:
      throw new Error("Unknown serialized value type");
  }
}
export function serializeProject(game: DataModel): ProjectDocument {
  const nodes = new Set<RBXInstance>([game, ...game.GetDescendants()]);
  const encode = (v: unknown) =>
    encodeValue(v, (i) => (nodes.has(i) ? i.Id : null));
  const visit = (node: RBXInstance): SerializedNode => ({
    id: node.Id,
    className: node.ClassName,
    properties: Object.fromEntries(
      writableProperties(node).map((k) => [
        k,
        encode((node as unknown as Record<string, unknown>)[k]),
      ]),
    ),
    attributes: Object.fromEntries(
      Object.entries(node.GetAttributes()).map(([k, v]) => [k, encode(v)]),
    ),
    children: node.GetChildren().map(visit),
  });
  return { version: 1, savedAt: Date.now(), root: visit(game) };
}
export function deserializeProject(document: ProjectDocument): DataModel {
  if (document?.version !== 1 || document.root?.className !== "DataModel")
    throw new Error("Unsupported or invalid project document");
  const nodes = new Map<string, RBXInstance>();
  const pairs: [SerializedNode, RBXInstance][] = [];
  let count = 0;
  const visit = (data: SerializedNode, depth = 0): RBXInstance => {
    if (depth > 200 || ++count > 20000)
      throw new Error("Project hierarchy limit exceeded");
    if (
      !data ||
      typeof data.id !== "string" ||
      nodes.has(data.id) ||
      !isKnownClass(data.className) ||
      !Array.isArray(data.children)
    )
      throw new Error("Invalid instance record");
    const node = Instance.new(data.className);
    Object.defineProperty(node, "Id", { value: data.id, enumerable: true });
    nodes.set(data.id, node);
    pairs.push([data, node]);
    for (const child of data.children) visit(child, depth + 1).Parent = node;
    return node;
  };
  let root: RBXInstance | undefined;
  try {
    root = visit(document.root);
    const decode = (v: Encoded) =>
      decodeValue(v, (ref) =>
        typeof ref === "string" ? (nodes.get(ref) ?? null) : null,
      );
    for (const [data, node] of pairs) {
      const allowed = writableProperties(node);
      if (!data.properties || !data.attributes)
        throw new Error("Missing instance properties");
      for (const key of allowed)
        if (Object.prototype.hasOwnProperty.call(data.properties, key))
          (node as unknown as Record<string, unknown>)[key] = decode(
            data.properties[key],
          );
      for (const [key, value] of Object.entries(data.attributes))
        node.SetAttribute(key, decode(value));
    }
    return root as DataModel;
  } catch (error) {
    for (const node of nodes.values()) node.Destroy();
    throw error;
  }
}
