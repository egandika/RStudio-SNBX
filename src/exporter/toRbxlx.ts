import { Vector3 } from "../runtime/datatypes";
import {
  BasePart,
  BoolValue,
  ClickDetector,
  DataModel,
  Humanoid,
  IntValue,
  LuaSourceContainer,
  Model,
  Part,
  RBXInstance,
  StringValue,
  SpawnLocation,
} from "../runtime/instance";
const xml = (s: string) =>
  s
    .replace(
      /[<>&"']/g,
      (c) =>
        ({
          "<": "&lt;",
          ">": "&gt;",
          "&": "&amp;",
          '"': "&quot;",
          "'": "&apos;",
        })[c]!,
    )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
function cdata(source: string): string {
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      source,
    )
  )
    throw new Error("Source contains characters forbidden by XML 1.0");
  return "<![CDATA[" + source.replace(/\]\]>/g, "]]]]><![CDATA[>") + "]]>";
}
/** Roblox XML v4 serializer for the implemented Instance classes and properties. */
export function toRbxlx(game: DataModel): string {
  const exported = game.GetDescendants();
  const refs = new Map(
    exported.map((node, i) => [
      node,
      `RBX${(i + 1).toString(16).padStart(32, "0")}`,
    ]),
  );
  const referent = (n: RBXInstance) => refs.get(n) ?? "null";
  const tag = (
    kind: string,
    name: string,
    value: string | number | boolean,
  ) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error(`Cannot export non-finite ${name}`);
    if (kind === "bool" && typeof value !== "boolean")
      throw new Error(`Invalid boolean ${name}`);
    return `<${kind} name="${name}">${typeof value === "string" ? xml(value) : value}</${kind}>`;
  };
  const item = (node: RBXInstance): string => {
    let p =
      tag("string", "Name", node.Name) +
      tag("bool", "Archivable", node.Archivable);
    if (node instanceof BasePart) {
      const numeric = [
        node.Size.X,
        node.Size.Y,
        node.Size.Z,
        node.Position.X,
        node.Position.Y,
        node.Position.Z,
        node.CFrame.Rotation.X,
        node.CFrame.Rotation.Y,
        node.CFrame.Rotation.Z,
        node.Color.R,
        node.Color.G,
        node.Color.B,
      ];
      if (numeric.some((n) => !Number.isFinite(n)))
        throw new Error(
          `Cannot export non-finite part data: ${node.GetFullName()}`,
        );
      const v = node.Size;
      p += `<Vector3 name="size"><X>${v.X}</X><Y>${v.Y}</Y><Z>${v.Z}</Z></Vector3>`;
      const cf = node.CFrame,
        pos = cf.Position;
      const x = cf.VectorToWorldSpace(Vector3.xAxis),
        y = cf.VectorToWorldSpace(Vector3.yAxis),
        z = cf.VectorToWorldSpace(Vector3.zAxis);
      p += `<CoordinateFrame name="CFrame"><X>${pos.X}</X><Y>${pos.Y}</Y><Z>${pos.Z}</Z><R00>${x.X}</R00><R01>${y.X}</R01><R02>${z.X}</R02><R10>${x.Y}</R10><R11>${y.Y}</R11><R12>${z.Y}</R12><R20>${x.Z}</R20><R21>${y.Z}</R21><R22>${z.Z}</R22></CoordinateFrame>`;
      p += tag(
        "Color3uint8",
        "Color3uint8",
        0xff000000 +
          (Math.round(node.Color.R * 255) << 16) +
          (Math.round(node.Color.G * 255) << 8) +
          Math.round(node.Color.B * 255),
      );
      for (const key of [
        "Anchored",
        "CanCollide",
        "CanTouch",
        "CanQuery",
        "CastShadow",
      ] as const)
        p += tag("bool", key, node[key]);
      for (const key of ["Transparency", "Reflectance"] as const)
        p += tag("float", key, node[key]);
      p += tag("token", "Material", node.Material.Value);
      if (node instanceof Part)
        p += tag(
          "token",
          "shape",
          { Ball: 0, Block: 1, Cylinder: 2 }[
            node.Shape.Name as "Ball" | "Block" | "Cylinder"
          ],
        );
      if (node instanceof SpawnLocation)
        p +=
          tag("bool", "Neutral", node.Neutral) +
          tag("int", "Duration", node.Duration);
    }
    if (node instanceof LuaSourceContainer)
      p += `<ProtectedString name="Source">${cdata(node.Source)}</ProtectedString>`;
    if (node instanceof IntValue) p += tag("int64", "Value", node.Value);
    if (node instanceof StringValue) p += tag("string", "Value", node.Value);
    if (node instanceof BoolValue) p += tag("bool", "Value", node.Value);
    if (node instanceof Humanoid)
      for (const key of [
        "MaxHealth",
        "Health",
        "WalkSpeed",
        "JumpPower",
      ] as const)
        p += tag("float", key, node[key]);
    if (node instanceof ClickDetector)
      p += tag("float", "MaxActivationDistance", node.MaxActivationDistance);
    if (node instanceof Model)
      p += tag(
        "Ref",
        "PrimaryPart",
        node.PrimaryPart ? referent(node.PrimaryPart) : "null",
      );
    if (node.ClassName === "Script" || node.ClassName === "LocalScript")
      p += tag(
        "bool",
        "Disabled",
        !(node as unknown as { Enabled: boolean }).Enabled,
      );
    return `<Item class="${xml(node.ClassName)}" referent="${referent(node)}"><Properties>${p}</Properties>${node.GetChildren().map(item).join("")}</Item>`;
  };
  return `<?xml version="1.0" encoding="utf-8"?><roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="4"><External>null</External><External>nil</External>${game.GetChildren().map(item).join("")}</roblox>`;
}
export function downloadRbxlx(game: DataModel): void {
  const url = URL.createObjectURL(
    new Blob([toRbxlx(game)], { type: "application/xml" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "rstudio-project.rbxlx";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const exportRbxlx = toRbxlx;
/** JSON-safe response for a browser bridge or another agent transport. */
export function rbxlxForAgent(game: DataModel) {
  const xml = toRbxlx(game);
  return {
    filename: "rstudio-project.rbxlx",
    xml,
    bytes: new TextEncoder().encode(xml).byteLength,
  };
}
