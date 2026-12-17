using UnrealBuildTool;
public class StormFortEditorTarget : TargetRules
{
    public StormFortEditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("StormFort");
    }
}
