#include "SFGameMode.h"
#include "SFCharacter.h"
#include "SFHUD.h"
#include "SFProp.h"
#include "SFShapes.h"
#include "Engine/DirectionalLight.h"
#include "Components/LightComponent.h"
#include "GameFramework/PlayerController.h"
#include "Kismet/GameplayStatics.h"
#include "EngineUtils.h"
#include "DrawDebugHelpers.h"

ASFGameMode::ASFGameMode()
{
    PrimaryActorTick.bCanEverTick = true;
    DefaultPawnClass = nullptr;
    HUDClass = ASFHUD::StaticClass();
}

void ASFGameMode::BuildWorld()
{
    UWorld* W = GetWorld();
    for (const FRotator& R : { FRotator(-50, 30, 0), FRotator(-35, 210, 0) })
        if (ADirectionalLight* L = W->SpawnActor<ADirectionalLight>(FVector(0, 0, 2000), R))
        {
            L->GetLightComponent()->SetMobility(EComponentMobility::Movable);
            L->GetLightComponent()->SetIntensity(R.Yaw < 100 ? 5.f : 1.5f);
        }

    auto Prop = [W](FVector At) { return W->SpawnActor<ASFProp>(At, FRotator::ZeroRotator); };
    auto Add = [](ASFProp* A, const TCHAR* Shape, FVector Loc, FVector Scale, FLinearColor Color, FRotator Rot = FRotator::ZeroRotator)
    { SFAddShape(A, A->GetRootComponent(), Shape, Loc, Scale, Color, true, Rot); };

    Add(Prop(FVector(0, 0, -50)), TEXT("Cube"), FVector::ZeroVector, {200, 200, 1}, {0.08f, 0.22f, 0.04f});

    FRandomStream Rand(FMath::Rand());
    auto Spot = [&Rand] { return FVector(Rand.FRandRange(-8500, 8500), Rand.FRandRange(-8500, 8500), 0); };

    // 段々の丘
    for (int32 i = 0; i < 8; ++i)
    {
        ASFProp* Hill = Prop(Spot());
        for (int32 s = 0; s < 6; ++s)
            Add(Hill, TEXT("Cylinder"), FVector(0, 0, 20 + s * 40), FVector(16 - s * 2, 16 - s * 2, 0.4f), {0.12f, 0.18f, 0.05f});
    }
    // 木（撃つと木材）
    for (int32 i = 0; i < 120; ++i)
    {
        ASFProp* Tree = Prop(Spot());
        Tree->Health = 100.f;
        Tree->Wood = 1;
        Add(Tree, TEXT("Cylinder"), {0, 0, 150}, {0.5f, 0.5f, 3}, {0.15f, 0.07f, 0.02f});
        Add(Tree, TEXT("Cone"), {0, 0, 400}, {3, 3, 3}, {0.02f, 0.14f, 0.04f});
    }
    // 補給箱（撃って壊すとシールド・木材・弾を補給）
    for (int32 i = 0; i < 25; ++i)
    {
        ASFProp* Crate = Prop(Spot());
        Crate->Health = 40.f;
        Crate->bSupply = true;
        Add(Crate, TEXT("Cube"), {0, 0, 40}, {1.2f, 0.8f, 0.8f}, {0.8f, 0.5f, 0.02f});
    }
    // 入口と屋根のある家
    for (int32 i = 0; i < 14; ++i)
    {
        ASFProp* House = Prop(Spot());
        const FLinearColor Wall(Rand.FRandRange(0.2f, 0.7f), Rand.FRandRange(0.2f, 0.5f), Rand.FRandRange(0.2f, 0.6f));
        Add(House, TEXT("Cube"), {-300, 0, 150}, {0.2f, 6, 3}, Wall);
        Add(House, TEXT("Cube"), {0, -300, 150}, {6, 0.2f, 3}, Wall);
        Add(House, TEXT("Cube"), {0, 300, 150}, {6, 0.2f, 3}, Wall);
        for (float Y : {-200.f, 200.f}) Add(House, TEXT("Cube"), {300, Y, 150}, {0.2f, 2, 3}, Wall);
        Add(House, TEXT("Cube"), {0, 0, 310}, {6.4f, 6.4f, 0.2f}, {0.25f, 0.04f, 0.03f});
    }
}

void ASFGameMode::BeginPlay()
{
    Super::BeginPlay();
    BuildWorld();
    FActorSpawnParameters Params;
    Params.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AdjustIfPossibleButAlwaysSpawn;
    const int32 Count = 16;
    for (int32 i = 0; i < Count; ++i)
    {
        const float A = 2.f * PI * i / Count;
        const FVector At(FMath::Cos(A) * 6500, FMath::Sin(A) * 6500, 600);
        ASFCharacter* C = GetWorld()->SpawnActor<ASFCharacter>(At, FRotator::ZeroRotator, Params);
        if (!C) continue;
        C->Setup(i);
        if (i == 0) Player = C;
    }
    if (APlayerController* PC = UGameplayStatics::GetPlayerController(this, 0))
        if (Player)
        {
            if (AController* AI = Player->GetController()) { AI->UnPossess(); AI->Destroy(); }
            PC->Possess(Player);
            PC->SetInputMode(FInputModeGameOnly());
        }
}

// ルール: 45秒待機 → 30秒かけて半径を6割に縮小、を繰り返す。最後の1人が勝者
void ASFGameMode::Tick(float Dt)
{
    Super::Tick(Dt);
    APlayerController* PC = UGameplayStatics::GetPlayerController(this, 0);
    if (PC && PC->WasInputKeyJustPressed(EKeys::Enter) && bOver)
        UGameplayStatics::OpenLevel(this, FName(*UGameplayStatics::GetCurrentLevelName(this)));
    if (bOver) return;

    Timer -= Dt;
    if (Timer <= 0.f)
    {
        const bool bWasWaiting = NextRadius >= Radius;
        NextRadius = bWasWaiting ? Radius * 0.6f : Radius;
        Timer = bWasWaiting ? 30.f : 45.f;
    }
    if (NextRadius < Radius) Radius -= (Radius - NextRadius) * FMath::Min(1.f, Dt / FMath::Max(Timer, Dt));
    DrawDebugCircle(GetWorld(), FVector(0, 0, 30), Radius, 96, FColor::Purple, false, -1.f, 0, 40.f, FVector(1, 0, 0), FVector(0, 1, 0), false);

    StormTick += Dt;
    const bool bDamage = StormTick >= 1.f;
    if (bDamage) StormTick = 0.f;
    Alive = 0;
    for (TActorIterator<ASFCharacter> It(GetWorld()); It; ++It)
    {
        if (bDamage && It->GetActorLocation().Size2D() > Radius) It->Hurt(Radius < 2000.f ? 10.f : 4.f);
        if (!It->bDead) ++Alive;
    }
    bOver = Player && (Player->bDead || Alive <= 1);
}
