#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "SFProp.generated.h"

// 地形・木・家・建築物の共通アクター
UCLASS()
class ASFProp : public AActor
{
    GENERATED_BODY()
public:
    ASFProp() { RootComponent = CreateDefaultSubobject<USceneComponent>(TEXT("Root")); }
    float Health = 1000000.f; // 地形は壊れない
    bool bSupply = false;    // 補給箱
    int32 Wood = 0;           // 撃つと手に入る木材
    void Hit(float Damage) { Health -= Damage; if (Health <= 0.f) Destroy(); }
};
