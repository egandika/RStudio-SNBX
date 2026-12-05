// Adapter for the pinned Luau CLI. No game code is evaluated by this driver.
#pragma once
#include "Luau/Scope.h"
#include <fstream>
#include <sstream>
#include <unordered_map>
LUAU_DYNAMIC_FASTINT(LuauConstraintGeneratorRecursionLimit)
LUAU_FASTINT(LuauTarjanChildLimit)
LUAU_FASTINT(LuauCheckRecursionLimit)
LUAU_FASTINT(LuauTypeInferRecursionLimit)

struct SboxContext
{
    std::unordered_map<std::string, std::unordered_map<std::string, std::string>> edges;
    SboxContext()
    {
        std::ifstream file("sbox-context.tsv");
        std::string line;
        while (std::getline(file, line))
        {
            std::istringstream row(line); std::string parent, property, target;
            if (std::getline(row,parent,'\t') && std::getline(row,property,'\t') && std::getline(row,target)) edges[parent][property]=target;
        }
    }
    std::optional<std::string> lookup(const std::string& parent, const std::string& key) const
    {
        auto it=edges.find(parent); if(it==edges.end()) return std::nullopt;
        auto child=it->second.find(key); if(child==it->second.end()) return std::nullopt;
        return child->second;
    }
    static std::string fileName(std::string name) { if(name.substr(0,2)=="./") name.erase(0,2); return name; }
    std::optional<std::string> resolve(const Luau::ModuleInfo* context, Luau::AstExpr* node, unsigned depth=0) const
    {
        if(!context || depth>64) return std::nullopt;
        std::string parent=fileName(context->name);
        for(const auto& entry:edges)
        {
            auto file=entry.second.find("@file");
            if(file!=entry.second.end() && file->second==parent) {parent=entry.first;break;}
        }
        if(auto global=node->as<Luau::AstExprGlobal>()) return lookup(fileName(context->name),global->name.value);
        if(auto index=node->as<Luau::AstExprIndexName>()) return lookup(parent,index->index.value);
        if(auto index=node->as<Luau::AstExprIndexExpr>())
            if(auto key=index->index->as<Luau::AstExprConstantString>()) return lookup(parent,std::string(key->value.data,key->value.size));
        if(auto call=node->as<Luau::AstExprCall>();call && call->self && call->args.size==1)
            if(auto method=call->func->as<Luau::AstExprIndexName>())
                if(std::string(method->index.value)=="GetService" || std::string(method->index.value)=="WaitForChild" || std::string(method->index.value)=="FindFirstChild")
                    if(auto key=call->args.data[0]->as<Luau::AstExprConstantString>()) return lookup(parent,(std::string(method->index.value)=="GetService" ? "@service:" : "@child:")+std::string(key->value.data,key->value.size));
        return std::nullopt;
    }
};
static SboxContext& sboxContext() { static SboxContext value; return value; }

static bool sboxLoadDefinitions(Luau::Frontend& frontend)
{
    auto definitions=readFile("roblox.d.luau");
    if(!definitions) return true; // language-only invocation, no API-loaded receipt
    // The trusted, pinned full API graph exceeds the default substitution graph
    // limit. Raise it only while loading definitions; restore for user source.
    int previousGenerator=DFInt::LuauConstraintGeneratorRecursionLimit.value;DFInt::LuauConstraintGeneratorRecursionLimit.value=2000;
    int previousInfer=FInt::LuauTypeInferRecursionLimit.value;FInt::LuauTypeInferRecursionLimit.value=2000;
    int previous=FInt::LuauTarjanChildLimit.value;
    int previousCheck=FInt::LuauCheckRecursionLimit.value; FInt::LuauCheckRecursionLimit.value=2000;
    FInt::LuauTarjanChildLimit.value=1000000;
    auto loaded=frontend.loadDefinitionFile(frontend.globals,frontend.globals.globalScope,*definitions,"@roblox",false);
    DFInt::LuauConstraintGeneratorRecursionLimit.value=previousGenerator;FInt::LuauTypeInferRecursionLimit.value=previousInfer; FInt::LuauTarjanChildLimit.value=previous; FInt::LuauCheckRecursionLimit.value=previousCheck;
    if(!loaded.success) { for(const auto& e:loaded.parseResult.errors)fprintf(stderr,"Definition parse: %s\n",e.getMessage().c_str()); if(loaded.module)for(const auto& e:loaded.module->errors)fprintf(stderr,"Definition (%d): %s\n",e.location.begin.line+1,Luau::toString(e).c_str()); fprintf(stderr,"SboxDefinitionError: pinned API/context definitions could not be loaded\n");return false;}
    frontend.prepareModuleScope=[&frontend](const Luau::ModuleName& module, const Luau::ScopePtr& scope, bool)
    {
        for(const char* global : {"script","game","workspace"})
        {
            auto id=sboxContext().lookup(SboxContext::fileName(module),global);
            if(!id) continue;
            auto type=frontend.globals.globalScope->lookupType("SboxNode"+*id);
            if(type) scope->bindings[Luau::AstName{global}]=Luau::Binding{type->type};
        }
    };
    printf("SBOX_API_V1\n");
    return true;
}
