import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { assertCategoryExists } from "./categories.service";
import { getBusinessSettings } from "./settings.service";
import { getLowStockProductIds, isLowStock } from "./stockLevels";
import { detectImageType, storage } from "./storage.service";

interface ListProductsParams {
  search?: string;
  categoryId?: number;
  lowStock?: boolean;
  page: number;
  perPage: number;
}

interface ProductInput {
  sku: string;
  barcode: string;
  name: string;
  description?: string | null;
  unit?: string;
  isActive?: boolean;
  categoryId?: number | null;
  unitPrice?: number;
  reorderLevel?: number;
}

interface UpdateProductInput {
  sku?: string;
  barcode?: string;
  name?: string;
  description?: string | null;
  unit?: string;
  isActive?: boolean;
  categoryId?: number | null;
  unitPrice?: number;
  reorderLevel?: number;
}

const productSelect = {
  id: true,
  sku: true,
  barcode: true,
  name: true,
  description: true,
  unit: true,
  isActive: true,
  categoryId: true,
  category: { select: { id: true, name: true, slug: true } },
  unitPrice: true,
  reorderLevel: true,
  imageUrl: true,
  createdAt: true,
  updatedAt: true,

  _count: {
    select: {
      items: {
        where: {
          status: "in_stock",
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

export function formatProduct(product: any) {
  const { _count, ...data } = product;
  const quantity = _count?.items ?? 0;

  return {
    ...data,
    quantity,
    lowStock: isLowStock(quantity, data.reorderLevel ?? 0),
  };
}

export async function listProducts(params: ListProductsParams) {
  const search = params.search?.trim();

  const conditions: Prisma.ProductWhereInput[] = [];

  if (search) {
    conditions.push(
      {
        name: {
          contains: search,
          mode: "insensitive",
        },
      },
      {
        sku: {
          contains: search,
          mode: "insensitive",
        },
      },
      {
        barcode: {
          contains: search,
          mode: "insensitive",
        },
      }
    );

    if (/^\d+$/.test(search)) {
      conditions.push({
        id: Number(search),
      });
    }
  }

  const lowStockIds = params.lowStock ? await getLowStockProductIds() : undefined;

  const where: Prisma.ProductWhereInput = {
    deletedAt: null,

    ...(params.categoryId ? { categoryId: params.categoryId } : {}),

    ...(lowStockIds ? { id: { in: lowStockIds } } : {}),

    ...(conditions.length
      ? {
          OR: conditions,
        }
      : {}),
  };

  const [total, products] = await Promise.all([
    prisma.product.count({ where }),

    prisma.product.findMany({
      where,
      select: productSelect,
      orderBy: {
        createdAt: "desc",
      },
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return {
    products: products.map(formatProduct),

    meta: {
      currentPage: params.page,
      perPage: params.perPage,
      total,
      lastPage: Math.max(1, Math.ceil(total / params.perPage)),
    },
  };
}

export async function getProductById(id: number) {
  const product = await prisma.product.findFirst({
    where: {
      id,
      deletedAt: null,
    },
    select: productSelect,
  });

  if (!product) {
    throw ApiError.notFound("Product not found");
  }

  return formatProduct(product);
}

export async function getProductByBarcode(barcode: string) {
  const product = await prisma.product.findFirst({
    where: {
      barcode,
      deletedAt: null,
    },
    select: productSelect,
  });

  if (!product) {
    throw ApiError.notFound("Product not found");
  }

  return formatProduct(product);
}

export async function getProductBySku(sku: string) {
  const product = await prisma.product.findFirst({
    where: {
      sku,
      deletedAt: null,
    },
    select: productSelect,
  });

  if (!product) {
    throw ApiError.notFound("Product not found");
  }

  return formatProduct(product);
}

export async function createProduct(input: ProductInput) {
  await assertSkuAvailable(input.sku);
  await assertBarcodeAvailable(input.barcode);
  if (input.categoryId) await assertCategoryExists(input.categoryId);

  const product = await prisma.product.create({
    data: {
      sku: input.sku,
      barcode: input.barcode,
      name: input.name,
      description: input.description ?? null,
      unit: input.unit ?? "piece",
      categoryId: input.categoryId ?? null,
      unitPrice: new Prisma.Decimal(input.unitPrice ?? 0),
      reorderLevel: input.reorderLevel ?? (await getBusinessSettings()).lowStockDefault,
      isActive: input.isActive ?? true,
    },

    select: productSelect,
  });

  return formatProduct(product);
}

export async function updateProduct(id: number, input: UpdateProductInput) {
  const existing = await prisma.product.findFirst({
    where: {
      id,
      deletedAt: null,
    },
  });

  if (!existing) {
    throw ApiError.notFound("Product not found");
  }

  if (input.sku && input.sku !== existing.sku) {
    await assertSkuAvailable(input.sku, id);
  }

  if (input.barcode && input.barcode !== existing.barcode) {
    await assertBarcodeAvailable(input.barcode, id);
  }

  if (input.categoryId) await assertCategoryExists(input.categoryId);

  const product = await prisma.product.update({
    where: {
      id,
    },

    data: {
      ...(input.sku !== undefined ? { sku: input.sku } : {}),

      ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),

      ...(input.name !== undefined ? { name: input.name } : {}),

      ...(input.description !== undefined
        ? { description: input.description }
        : {}),

      ...(input.unit !== undefined ? { unit: input.unit } : {}),

      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),

      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),

      ...(input.unitPrice !== undefined ? { unitPrice: new Prisma.Decimal(input.unitPrice) } : {}),

      ...(input.reorderLevel !== undefined ? { reorderLevel: input.reorderLevel } : {}),
    },

    select: productSelect,
  });

  return formatProduct(product);
}

// Permission check lives on the route.
export async function deleteProduct(id: number) {
  const product = await prisma.product.findFirst({
    where: {
      id,
      deletedAt: null,
    },
  });

  if (!product) {
    throw ApiError.notFound("Product not found");
  }

  const availableItems = await prisma.item.count({
    where: {
      productId: id,
      status: "in_stock",
    },
  });

  if (availableItems > 0) {
    throw ApiError.unprocessable("Product cannot be deleted", {
      product: [`Product still has ${availableItems} item(s) in stock`],
    });
  }

  await prisma.product.update({
    where: {
      id,
    },

    data: {
      isActive: false,
      deletedAt: new Date(),
    },
  });
}

async function assertSkuAvailable(sku: string, excludeId?: number) {
  const existing = await prisma.product.findFirst({
    where: {
      sku,

      ...(excludeId
        ? {
            NOT: {
              id: excludeId,
            },
          }
        : {}),
    },
  });

  if (existing) {
    throw ApiError.unprocessable("Validation failed", {
      sku: [
        existing.deletedAt
          ? "SKU belongs to an archived product"
          : "SKU is already in use",
      ],
    });
  }
}

async function assertBarcodeAvailable(barcode: string, excludeId?: number) {
  const existing = await prisma.product.findFirst({
    where: {
      barcode,

      ...(excludeId
        ? {
            NOT: {
              id: excludeId,
            },
          }
        : {}),
    },
  });

  if (existing) {
    throw ApiError.unprocessable("Validation failed", {
      barcode: [
        existing.deletedAt
          ? "Barcode belongs to an archived product"
          : "Barcode is already in use",
      ],
    });
  }
}

/**
 * Replaces the product's image. The new file is stored before the old
 * one is removed, so a failed upload never leaves the product without
 * its previous image.
 */
export async function setProductImage(id: number, file: Express.Multer.File | undefined) {
  if (!file) {
    throw ApiError.unprocessable("Validation failed", { image: ["Choose an image to upload"] });
  }

  const type = detectImageType(file.buffer);
  if (!type) {
    throw ApiError.unprocessable("Validation failed", {
      image: ["The file isn't a valid JPEG, PNG, WebP or GIF image"],
    });
  }

  const existing = await prisma.product.findFirst({ where: { id, deletedAt: null }, select: { imageUrl: true } });
  if (!existing) {
    throw ApiError.notFound("Product not found");
  }

  const imageUrl = await storage.save(file.buffer, { folder: "products", ...type });

  const product = await prisma.product.update({
    where: { id },
    data: { imageUrl },
    select: productSelect,
  });

  if (existing.imageUrl) {
    await storage.remove(existing.imageUrl).catch(() => undefined);
  }

  return formatProduct(product);
}

export async function removeProductImage(id: number) {
  const existing = await prisma.product.findFirst({ where: { id, deletedAt: null }, select: { imageUrl: true } });
  if (!existing) {
    throw ApiError.notFound("Product not found");
  }

  const product = await prisma.product.update({
    where: { id },
    data: { imageUrl: null },
    select: productSelect,
  });

  if (existing.imageUrl) {
    await storage.remove(existing.imageUrl).catch(() => undefined);
  }

  return formatProduct(product);
}
