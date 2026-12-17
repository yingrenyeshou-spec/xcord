#pragma once
#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "SFGameMode.generated.h"

UCLASS()
class ASFGameMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    ASFGameMode();
    virtual void BeginPlay() override;
    virtual void Tick(float Dt) override;

    float Radius = 9000.f;
    float Timer = 45.f;
    int32 Alive = 0;
    bool bOver = false;
    UPROPERTY() TObjectPtr<class ASFCharacter> Player;

private:
    void BuildWorld();
    float NextRadius = 9000.f;
    float StormTick = 0.f;
};
