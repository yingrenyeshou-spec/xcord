#pragma once
#include "CoreMinimal.h"
#include "GameFramework/HUD.h"
#include "SFHUD.generated.h"

UCLASS()
class ASFHUD : public AHUD
{
    GENERATED_BODY()
public:
    virtual void DrawHUD() override;
};
