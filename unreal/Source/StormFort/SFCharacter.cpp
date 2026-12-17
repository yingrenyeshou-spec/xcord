#include "SFCharacter.h"
#include "SFShapes.h"
#include "SFProp.h"
#include "SFGameMode.h"
#include "Camera/CameraComponent.h"
#include "GameFramework/SpringArmComponent.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "Components/CapsuleComponent.h"
#include "Kismet/GameplayStatics.h"
#include "EngineUtils.h"
#include "DrawDebugHelpers.h"

ASFCharacter::ASFCharacter()
{
    PrimaryActorTick.bCanEverTick = true;
    AutoPossessAI = EAutoPossessAI::PlacedInWorldOrSpawned;
    GetCapsuleComponent()->SetCollisionResponseToChannel(ECC_Visibility, ECR_Block);
    Arm = CreateDefaultSubobject<USpringArmComponent>(TEXT("Arm"));
    Arm->SetupAttachment(RootComponent);
    Arm->TargetArmLength = 320.f;
    Arm->SocketOffset = FVector(0, 70, 80);
    Arm->bUsePawnControlRotation = true;
    Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Camera"));
    Camera->SetupAttachment(Arm);
    GetCharacterMovement()->JumpZVelocity = 600.f;
}

// オリジナルキャラ4体。体格・色・装備で見分ける
void ASFCharacter::Setup(int32 Type)
{
    struct FHero { const TCHAR* Name; FLinearColor Body, Accent; float Width; const TCHAR* Gear; FVector GearLoc, GearScale; };
    static const FHero Heroes[] = {
        { TEXT("ハヤテ"), {0.02f,0.35f,0.4f}, {0.9f,0.9f,0.9f}, 0.45f, TEXT("Cone"),     {0,0,88},   {0.3f,0.3f,0.3f} },
        { TEXT("イワオ"), {0.3f,0.12f,0.03f}, {0.9f,0.6f,0.05f},0.75f, TEXT("Cube"),     {-40,0,10}, {0.3f,0.6f,0.6f} },
        { TEXT("ツムギ"), {0.35f,0.03f,0.2f}, {0.2f,0.8f,0.3f}, 0.5f,  TEXT("Sphere"),   {-20,0,62}, {0.25f,0.25f,0.25f} },
        { TEXT("クロガネ"),{0.03f,0.03f,0.05f},{0.8f,0.03f,0.02f},0.6f,TEXT("Cylinder"), {0,0,82},   {0.5f,0.5f,0.08f} } };
    const FHero& H = Heroes[Type % 4];
    HeroName = H.Name;
    Hero = Type % 4;
    USceneComponent* R = RootComponent;
    SFAddShape(this, R, TEXT("Cylinder"), {0,0,5},  {H.Width, H.Width, 0.7f}, H.Body, false);
    SFAddShape(this, R, TEXT("Sphere"),   {0,0,60}, {0.4f,0.4f,0.4f}, {0.8f,0.5f,0.35f}, false);
    SFAddShape(this, R, TEXT("Cube"),     {19,0,65},{0.05f,0.25f,0.08f}, H.Accent, false);
    for (float Y : {-14.f, 14.f})
        Legs.Add(SFAddShape(this, R, TEXT("Cylinder"), {0,Y,-58}, {0.18f,0.18f,0.6f}, H.Accent, false));
    SFAddShape(this, R, H.Gear, H.GearLoc, H.GearScale, H.Accent, false);
    SFAddShape(this, R, TEXT("Cube"),     {40,30,10},{0.7f,0.08f,0.12f}, {0.1f,0.1f,0.1f}, false);
}

void ASFCharacter::Tick(float Dt)
{
    Super::Tick(Dt);
    ASFGameMode* Mode = GetWorld()->GetAuthGameMode<ASFGameMode>();
    if (bDead || !Mode) return;
    if (GetActorLocation().Z < -1000.f) { Hurt(1000.f); return; }
    Cooldown -= Dt;
    if (ReloadLeft > 0.f && (ReloadLeft -= Dt) <= 0.f) Ammo[Weapon] = SFWeapons[Weapon].Mag;
    if (Mode->bOver) return;
    AbilityLeft = FMath::Max(0.f, AbilityLeft - Dt);
    // 移動中は脚を前後に振る
    const float Speed = GetVelocity().Size2D();
    WalkPhase += Speed * Dt * 0.025f;
    const float Swing = Speed > 10.f ? FMath::Sin(WalkPhase) * 30.f : 0.f;
    for (int32 i = 0; i < Legs.Num(); ++i)
        Legs[i]->SetRelativeRotation(FRotator(i == 0 ? Swing : -Swing, 0, 0));
    if (IsPlayerControlled()) PlayerInput(Dt); else BotThink(Dt);
}

void ASFCharacter::PlayerInput(float Dt)
{
    APlayerController* PC = Cast<APlayerController>(GetController());
    float MX = 0.f, MY = 0.f;
    PC->GetInputMouseDelta(MX, MY);
    FRotator Rot = PC->GetControlRotation();
    Rot.Yaw += MX * 2.f;
    Rot.Pitch = FMath::Clamp(FRotator::NormalizeAxis(Rot.Pitch) + MY * 2.f, -70.f, 70.f);
    PC->SetControlRotation(Rot);

    const FRotator Yaw(0, Rot.Yaw, 0);
    auto Down = [PC](FKey K) { return PC->IsInputKeyDown(K) ? 1.f : 0.f; };
    AddMovementInput(Yaw.Vector(), Down(EKeys::W) - Down(EKeys::S));
    AddMovementInput(FRotationMatrix(Yaw).GetUnitAxis(EAxis::Y), Down(EKeys::D) - Down(EKeys::A));
    GetCharacterMovement()->MaxWalkSpeed = PC->IsInputKeyDown(EKeys::LeftShift) ? 850.f : 550.f;
    if (PC->WasInputKeyJustPressed(EKeys::SpaceBar)) Jump();
    if (PC->WasInputKeyJustPressed(EKeys::G)) UseAbility();
    if (PC->WasInputKeyJustPressed(EKeys::Q)) Build(0);
    if (PC->WasInputKeyJustPressed(EKeys::E)) Build(1);
    if (PC->WasInputKeyJustPressed(EKeys::F)) Build(2);
    if (PC->WasInputKeyJustPressed(EKeys::R)) StartReload();
    if (PC->WasInputKeyJustPressed(EKeys::One)) Equip(0);
    if (PC->WasInputKeyJustPressed(EKeys::Two)) Equip(1);
    if (PC->WasInputKeyJustPressed(EKeys::Three)) Equip(2);
    if (PC->IsInputKeyDown(EKeys::LeftMouseButton))
    {
        // カメラからの視線上、キャラより前の位置から判定する
        const FVector Dir = Rot.Vector();
        const FVector Eye = Camera->GetComponentLocation();
        Fire(Eye + Dir * FVector::DotProduct(GetActorLocation() - Eye, Dir), Dir);
    }
}

void ASFCharacter::BotThink(float Dt)
{
    ASFGameMode* Mode = GetWorld()->GetAuthGameMode<ASFGameMode>();
    ASFCharacter* Target = nullptr;
    float Best = 2500.f;
    for (TActorIterator<ASFCharacter> It(GetWorld()); It; ++It)
    {
        const float D = FVector::Dist(GetActorLocation(), It->GetActorLocation());
        if (*It != this && !It->bDead && D < Best) { Best = D; Target = *It; }
    }
    const bool bOutside = GetActorLocation().Size2D() > Mode->Radius * 0.8f;
    FVector Goal = (bOutside || !Target) ? FVector(0, 0, GetActorLocation().Z) : Target->GetActorLocation();
    const FVector To = Goal - GetActorLocation();
    SetActorRotation(FRotator(0, To.Rotation().Yaw, 0));
    GetCharacterMovement()->MaxWalkSpeed = 420.f;
    if (bOutside || Best > 900.f) AddMovementInput(To.GetSafeNormal2D());
    if (GetVelocity().Size2D() < 20.f && FMath::FRand() < Dt) Jump();
    if (Target && Health < 70.f) UseAbility();
    if (Target) Equip(Best < 600.f ? 1 : Best > 1600.f ? 2 : 0);
    if (Target && Cooldown <= 0.f)
    {
        const FVector Aim = (Target->GetActorLocation() - GetActorLocation()).GetSafeNormal();
        Fire(GetActorLocation(), FMath::VRandCone(Aim, FMath::DegreesToRadians(5.f)));
        Cooldown = FMath::Max(Cooldown, 0.7f); // ボットは連射を遅くする
    }
}

void ASFCharacter::Fire(FVector From, FVector Dir)
{
    if (Cooldown > 0.f || ReloadLeft > 0.f) return;
    if (Ammo[Weapon] <= 0) { StartReload(); return; }
    const FSFWeapon& Gun = SFWeapons[Weapon];
    --Ammo[Weapon];
    Cooldown = Gun.Interval;
    FCollisionQueryParams Params;
    Params.AddIgnoredActor(this);
    for (int32 i = 0; i < Gun.Pellets; ++i)
    {
        FHitResult Hit;
        FVector End = From + FMath::VRandCone(Dir, FMath::DegreesToRadians(Gun.Spread)) * Gun.Range;
        if (GetWorld()->LineTraceSingleByChannel(Hit, From, End, ECC_Visibility, Params))
        {
            End = Hit.ImpactPoint;
            if (ASFCharacter* C = Cast<ASFCharacter>(Hit.GetActor())) C->Hurt(Gun.Damage);
            else if (ASFProp* P = Cast<ASFProp>(Hit.GetActor()))
            {
                const bool bWasAlive = P->Health > 0.f;
                if (bWasAlive && P->Wood > 0) Wood = FMath::Min(Wood + 5, 500);
                P->Hit(Gun.Damage * 1.7f);
                if (bWasAlive && P->bSupply && P->Health <= 0.f)
                {
                    Shield = FMath::Min(Shield + 25.f, 100.f);
                    Wood = FMath::Min(Wood + 50, 500);
                    for (int32 w = 0; w < 3; ++w) Ammo[w] = SFWeapons[w].Mag;
                    ReloadLeft = 0.f;
                }
            }
        }
        DrawDebugLine(GetWorld(), GetActorLocation() + FVector(0, 0, 20), End, FColor::Yellow, false, 0.06f, 0, 2.f);
    }
}

// 持ち替えるとリロードは中断
void ASFCharacter::Equip(int32 Index)
{
    if (Index == Weapon) return;
    Weapon = Index;
    ReloadLeft = 0.f;
    Cooldown = FMath::Max(Cooldown, 0.3f);
}

void ASFCharacter::StartReload()
{
    if (ReloadLeft <= 0.f && Ammo[Weapon] < SFWeapons[Weapon].Mag) ReloadLeft = SFWeapons[Weapon].Reload;
}

// 0=壁 1=床 2=坂。4mグリッドに吸着
void ASFCharacter::Build(int32 Kind)
{
    if (Wood < 10) return;
    const float Yaw = FMath::GridSnap(GetControlRotation().Yaw, 90.0);
    const FVector Fwd = FRotator(0, Yaw, 0).Vector();
    FVector P = GetActorLocation() + Fwd * 300.f;
    P.X = FMath::GridSnap(P.X, 400.0);
    P.Y = FMath::GridSnap(P.Y, 400.0);
    const float Feet = GetActorLocation().Z - 88.f;
    FVector Loc(0, 0, 0), Scale(4, 4, 0.2f);
    FRotator Rot = FRotator::ZeroRotator;
    if (Kind == 0) { P -= Fwd * 200.f; Loc.Z = 150; Scale = FVector(0.2f, 4, 3); }
    if (Kind == 1) { Loc.Z = -10; }
    if (Kind == 2) { Loc.Z = 150; Scale.X = 5; Rot.Pitch = 37; }
    P.Z = Feet;
    ASFProp* Piece = GetWorld()->SpawnActor<ASFProp>(P, FRotator(0, Yaw, 0));
    if (!Piece) return;
    Piece->Health = 120.f;
    SFAddShape(Piece, Piece->GetRootComponent(), TEXT("Cube"), Loc, Scale, {0.35f, 0.18f, 0.05f}, true, Rot);
    Wood -= 10;
}

// ハヤテ=突進 / イワオ=シールド / ツムギ=回復 / クロガネ=大ジャンプ
void ASFCharacter::UseAbility()
{
    if (AbilityLeft > 0.f) return;
    AbilityLeft = 15.f;
    if (Hero == 0) LaunchCharacter(GetActorForwardVector() * 1800.f + FVector(0, 0, 200), true, true);
    if (Hero == 1) Shield = FMath::Min(Shield + 50.f, 100.f);
    if (Hero == 2) Health = FMath::Min(Health + 40.f, 100.f);
    if (Hero == 3) LaunchCharacter(FVector(0, 0, 1300), false, true);
}

void ASFCharacter::Hurt(float Damage)
{
    if (bDead) return;
    const float Blocked = FMath::Min(Shield, Damage);
    Shield -= Blocked;
    Health -= Damage - Blocked;
    if (Health > 0.f) return;
    bDead = true;
    Health = 0.f;
    SetActorHiddenInGame(true);
    SetActorEnableCollision(false);
    GetCharacterMovement()->DisableMovement();
}
