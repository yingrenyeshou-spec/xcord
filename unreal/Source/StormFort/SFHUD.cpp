#include "SFHUD.h"
#include "SFGameMode.h"
#include "SFCharacter.h"
#include "Engine/Canvas.h"
#include "Engine/Engine.h"

void ASFHUD::DrawHUD()
{
    Super::DrawHUD();
    const ASFGameMode* M = GetWorld()->GetAuthGameMode<ASFGameMode>();
    if (!M || !M->Player || !Canvas) return;
    const ASFCharacter* P = M->Player;
    UFont* Font = GEngine->GetMediumFont();
    DrawText(FString::Printf(TEXT("%s  HP %.0f  Shield %.0f  %s %d  Wood %d"), *P->HeroName, P->Health, P->Shield, SFWeapons[P->Weapon].Name, P->Ammo[P->Weapon], P->Wood),
        FLinearColor::White, 30, Canvas->SizeY - 60, Font, 1.5f);
    DrawText(FString::Printf(TEXT("Alive %d  Storm %.0fs"), M->Alive, M->Timer), FLinearColor::White, 30, 30, Font, 1.5f);
    DrawText(P->AbilityLeft > 0.f ? FString::Printf(TEXT("Ability %.0fs"), P->AbilityLeft) : FString(TEXT("Ability READY [G]")),
        FLinearColor::White, 30, Canvas->SizeY - 100, Font, 1.5f);
    DrawRect(FLinearColor::White, Canvas->SizeX / 2 - 2, Canvas->SizeY / 2 - 2, 4, 4);
    if (M->bOver)
        DrawText(P->bDead ? TEXT("DEFEAT - Enter") : TEXT("VICTORY - Enter"), FLinearColor::Yellow,
            Canvas->SizeX / 2 - 130, Canvas->SizeY / 3, Font, 2.5f);
}
