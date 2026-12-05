import {serializeProject,persistentProperties,FidelityError,type FidelityReport,type FidelityIssue} from '../storage/serialization';
import type {ExportOptions} from './toRbxlx';
import {
  DataModel,
  LuaSourceContainer,
  RBXInstance,
  Script,
} from "../runtime/instance";
export interface RojoExport {
  report:FidelityReport;
  files: Record<string, string>;
  project: { name: string; tree: Record<string, unknown> };
}
/** JSON file bundle. Preserve it as paths->UTF-8 content, or materialize it with the server exporter. */
export function exportRojo(game: DataModel,options:ExportOptions={}): RojoExport {
  const backup=serializeProject(game),issues:FidelityIssue[]=[];
  for(const node of [game,...game.GetDescendants()]){
    for(const key of Object.keys(node.GetAttributes()))issues.push({code:'ATTRIBUTES_UNSUPPORTED',path:`${node.Id}.attributes.${key}`,message:'Attribute is retained in the project JSON backup, not the Rojo sync tree.',severity:'warning'});
    for(const key of persistentProperties(node))if(!['Name','Archivable','Source','Enabled'].includes(key))issues.push({code:'PROPERTY_UNSUPPORTED',path:`${node.Id}.${key}`,message:'Property is retained in the project JSON backup, not this scripts-oriented Rojo bundle.',severity:'warning'});
    if(!node.Archivable)issues.push({code:'ARCHIVABLE_UNSUPPORTED',path:`${node.Id}.Archivable`,message:'Rojo bundle does not persist Archivable=false.',severity:'warning'});
  }
  const report:FidelityReport={format:'rojo',lossless:issues.length===0,issues,nativeStudioVerified:false};
  if(!report.lossless&&!options.allowLossy)throw new FidelityError(report);
  const files: Record<string, string> = {};
  const segment = (name: string) => {
    const encoded = encodeURIComponent(name || "Unnamed")
      .replace(/\./g, "%2E")
      .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16));
    return /^(init|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(encoded)
      ? "%" + encoded.charCodeAt(0).toString(16) + encoded.slice(1)
      : encoded;
  };
  const walk = (node: RBXInstance, path: string): void => {
    const children = node.GetChildren();
    if (node instanceof LuaSourceContainer) {
      const extension =
        node.ClassName === "LocalScript"
          ? ".client.luau"
          : node.ClassName === "Script"
            ? ".server.luau"
            : ".luau";
      const sourcePath = children.length
        ? `${path}/init${extension}`
        : `${path}${extension}`;
      files[sourcePath] = node.Source;
      files[children.length ? `${path}/init.meta.json` : `${path}.meta.json`] =
        JSON.stringify(
          {
            properties: {
              Name: node.Name,
              ...(node instanceof Script ? { Disabled: !node.Enabled } : {}),
            },
          },
          null,
          2,
        );
    } else {
      files[`${path}/init.meta.json`] = JSON.stringify(
        { className: node.ClassName, properties: { Name: node.Name } },
        null,
        2,
      );
    }
    const used = new Set<string>();
    for (const child of children) {
      let name = segment(child.Name),
        suffix = 2;
      const base = name;
      while (used.has(name.toLowerCase())) name = `${base}~${suffix++}`;
      used.add(name.toLowerCase());
      walk(child, `${path}/${name}`);
    }
  };
  const tree: Record<string, unknown> = Object.assign(Object.create(null), {
    $className: "DataModel",
  });
  const used = new Set<string>();
  for (const child of game.GetChildren()) {
    if (child.Name.startsWith('$')||Object.prototype.hasOwnProperty.call(tree, child.Name))
      throw new Error(
        "Duplicate or reserved root name cannot be represented in a Rojo project: " +
          child.Name,
      );
    let name = segment(child.Name),
      i = 2;
    while (used.has(name.toLowerCase())) name = segment(child.Name) + `~${i++}`;
    used.add(name.toLowerCase());
    walk(child, `src/${name}`);
    tree[child.Name] = { $className: child.ClassName, $path: `src/${name}` };
  }
  const project = {
    name: game.Name === "game" ? "rstudio-sbox" : game.Name,
    tree,
  };
  files["default.project.json"] = JSON.stringify(project, null, 2);
  files['rstudio.project.json']=JSON.stringify(backup,null,2);
  files['fidelity-report.json']=JSON.stringify(report,null,2);
  return { files, project,report };
}
export const toRojoJSON = exportRojo;
