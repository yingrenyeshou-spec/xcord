#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "SFCharacter.generated.h"

struct FSFWeapon { const TCHAR* Name; float Damage, Interval, Reload, Range, Spread; int32 Pellets, Mag; };
inline const FSFWeapon SFWeapons[3] = {
    { TEXT("Rifle"),   12.f, 0.18f, 1.8f,  8000.f, 1.f, 1, 30 },
    { TEXT("Scatter"),  9.f, 0.9f,  2.2f,  1500.f, 6.f, 8, 6 },
    { TEXT("Longshot"),75.f, 1.4f,  2.6f, 20000.f, 0.f, 1, 5 } };

UCLASS()
class ASFCharacter : public ACharacter
{
    GENERATED_BODY()
public:
    ASFCharacter();
    void Setup(int32 Type);
    void Hurt(float Damage);
    virtual void Tick(float Dt) override;

    FString HeroName;
    float AbilityLeft = 0.f;
    float Health = 100.f;
    float Shield = 50.f;
    int32 Wood = 100;
    int32 Ammo[3] = { 30, 6, 5 };
    int32 Weapon = 0;
    bool bDead = false;

private:
    void PlayerInput(float Dt);
    void BotThink(float Dt);
    void Fire(FVector From, FVector Dir);
    void Build(int32 Kind);
    void UseAbility();
    void Equip(int32 Index);
    void StartReload();
    int32 Hero = 0;
    float WalkPhase = 0.f;
    UPROPERTY() TArray<TObjectPtr<class UStaticMeshComponent>> Legs;

    UPROPERTY() TObjectPtr<class USpringArmComponent> Arm;
    UPROPERTY() TObjectPtr<class UCameraComponent> Camera;
    float Cooldown = 0.f;
    float ReloadLeft = 0.f;
};
