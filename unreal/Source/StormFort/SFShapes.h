#pragma once
#include "CoreMinimal.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInstanceDynamic.h"

// エンジン内蔵の基本形状だけで見た目を作る（追加アセット不要）
inline UStaticMeshComponent* SFAddShape(AActor* Owner, USceneComponent* Parent, const TCHAR* Shape,
    FVector Loc, FVector Scale, FLinearColor Color, bool bSolid, FRotator Rot = FRotator::ZeroRotator)
{
    UStaticMeshComponent* C = NewObject<UStaticMeshComponent>(Owner);
    C->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Engine/BasicShapes/%s.%s"), Shape, Shape)));
    C->SetMobility(EComponentMobility::Movable);
    C->SetupAttachment(Parent);
    C->SetRelativeTransform(FTransform(Rot, Loc, Scale));
    C->SetCollisionProfileName(bSolid ? TEXT("BlockAll") : TEXT("NoCollision"));
    C->RegisterComponent();
    UMaterialInterface* Base = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    UMaterialInstanceDynamic* M = UMaterialInstanceDynamic::Create(Base, C);
    M->SetVectorParameterValue(TEXT("Color"), Color);
    C->SetMaterial(0, M);
    return C;
}
