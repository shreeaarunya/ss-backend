-- CreateTable
CREATE TABLE "Doc" (
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Doc_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Item" (
    "collection" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "token" TEXT,
    "phone" TEXT,
    "code" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("collection","id")
);

-- CreateTable
CREATE TABLE "Counter" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Counter_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "Item_collection_token_idx" ON "Item"("collection", "token");

-- CreateIndex
CREATE INDEX "Item_collection_phone_idx" ON "Item"("collection", "phone");

-- CreateIndex
CREATE INDEX "Item_collection_code_idx" ON "Item"("collection", "code");

-- CreateIndex
CREATE INDEX "Item_collection_updatedAt_idx" ON "Item"("collection", "updatedAt");

