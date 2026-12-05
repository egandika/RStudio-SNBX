// Restrict upstream CLI I/O, and load pinned API definitions with a receipt.
import { readFile, writeFile, copyFile } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve } from "node:path";
export async function isolateAnalyzer(directory) {
  const path=resolve(directory,"CLI/src/Analyze.cpp");let source=await readFile(path,"utf8");
  await copyFile(fileURLToPath(new URL('./SboxAnalysis.h',import.meta.url)),resolve(directory,'CLI/src/SboxAnalysis.h'));
  if(source.includes('// SBOX_BOUNDED_CONTEXT_V2')) {
    source=source.replace('if(!file) return std::nullopt;\n        return Luau::ModuleInfo{*file};','return Luau::ModuleInfo{file ? *file : *nodeId};');
    await writeFile(path,source);return;
  }
  const start=source.indexOf('    std::optional<Luau::ModuleInfo> resolveModule('),brace=source.indexOf('{',start);
  if(start<0||brace<0)throw new Error('Pinned analyzer resolver signature changed');
  let depth=1,end=brace+1;while(depth&&end<source.length){if(source[end]==='{')depth++;if(source[end]==='}')depth--;end++;}
  if(depth)throw new Error('Cannot locate resolver body');
  source=source.slice(0,brace)+`{
        // SBOX_BOUNDED_CONTEXT_V2
        auto nodeId=sboxContext().resolve(context,node);
        if(!nodeId) return std::nullopt;
        auto file=sboxContext().lookup(*nodeId,"@file");
        return Luau::ModuleInfo{file ? *file : *nodeId};
    }`+source.slice(end);
  source=source.replace('Luau::Config result = parent ? readConfigRec(*parent, limits) : defaultConfig;','Luau::Config result = defaultConfig;');
  source=source.replace('struct CliFileResolver : Luau::FileResolver','#include "SboxAnalysis.h"\n\nstruct CliFileResolver : Luau::FileResolver');
  source=source.replace('        Luau::SourceCode::Type sourceType;',`        std::string safe=SboxContext::fileName(name);
        bool isModule=safe.size()>12 && safe.substr(0,7)=="module_" && safe.substr(safe.size()-5)==".luau" && safe.substr(7,safe.size()-12).find_first_not_of("0123456789")==std::string::npos;
        if(safe!="source.luau" && !isModule) return std::nullopt;
        Luau::SourceCode::Type sourceType;`);
  source=source.replace('    Luau::freeze(frontend.globals.globalTypes);','    if(!sboxLoadDefinitions(frontend)) return 2;\n    Luau::freeze(frontend.globals.globalTypes);');
  if(!source.includes('sboxLoadDefinitions(frontend)'))throw new Error('Pinned CLI initialization changed');
  await writeFile(path,source);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await isolateAnalyzer(process.argv[2]);
