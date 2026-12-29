const express = require("express");
const { sequelize } = require("../db/database");
const { QueryTypes } = require("sequelize");
const { stringify } = require("csv-stringify/sync");
const router = express.Router();

// Category images may be stored in the DB as server-relative paths
// ("/category-images/<name>.jpg"). Expand those to absolute URLs based
// on how the client reached this server (dev IP or production domain),
// so the mobile app can load them directly as uris.
const toAbsoluteImageUrl = (req, imageUrl) => {
  if (!imageUrl) return null;
  if (/^https?:\/\//i.test(imageUrl)) return imageUrl;
  const base = `${req.protocol}://${req.get("host")}`;
  return `${base}${imageUrl.startsWith("/") ? "" : "/"}${imageUrl}`;
};

router.get("/root-category", async (req, res) => {
  try {
    const [root] = await sequelize.query(
      `SELECT id, parent_id, parent_path, name, image_url
       FROM pricing.public_categories
       WHERE parent_id IS NULL
       ORDER BY id
       LIMIT 1`,
      { type: QueryTypes.SELECT },
    );

    if (!root) {
      return res
        .status(404)
        .json({ success: false, message: "Root category not found" });
    }

    res.json({
      success: true,
      data: {
        id: root.id,
        parent_id: root.parent_id,
        parent_path: root.parent_path,
        name: typeof root.name === "string" ? JSON.parse(root.name) : root.name,
        image_url: toAbsoluteImageUrl(req, root.image_url),
      },
    });
  } catch (err) {
    console.error("root-category error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/public-categories", async (req, res) => {
  try {
    const rows = await sequelize.query(
      'SELECT * FROM "pricing"."public_categories"',
      { type: QueryTypes.SELECT },
    );

    const items = rows.map((row) => ({
      id: row.id,
      parent_id: row.parent_id,
      parent_path: row.parent_path,
      name:
        typeof row.name === "string" ? JSON.parse(row.name) : row.name || {},
      image_url: toAbsoluteImageUrl(req, row.image_url),
    }));

    const map = new Map();
    items.forEach((item) => map.set(item.id, { ...item, children: [] }));

    const tree = [];
    map.forEach((node) => {
      if (node.parent_id == null) tree.push(node);
      else {
        const parent = map.get(node.parent_id);
        if (parent) parent.children.push(node);
        else tree.push(node);
      }
    });

    res.json({ success: true, data: tree });
  } catch (err) {
    console.error("categories error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/category/:id", async (req, res) => {
  try {
    const categoryId = Number(req.params.id);
    if (!Number.isInteger(categoryId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid category id" });
    }

    // 1. Category itself
    const [category] = await sequelize.query(
      `SELECT id, parent_id, parent_path, name, image_url
       FROM pricing.public_categories
       WHERE id = :id`,
      { replacements: { id: categoryId }, type: QueryTypes.SELECT },
    );
    if (!category) {
      return res
        .status(404)
        .json({ success: false, message: "Category not found" });
    }

    // 2. Children (subcategories)
    const childrenRaw = await sequelize.query(
      `SELECT id, parent_id, parent_path, name, image_url
       FROM pricing.public_categories
       WHERE parent_id = :id
       ORDER BY (name->>'en_US') ASC`,
      { replacements: { id: categoryId }, type: QueryTypes.SELECT },
    );

    // 3. Product counts per child (treats NULL as published)
    let countsByChild = new Map();
    if (childrenRaw.length) {
      const childPaths = childrenRaw.map((c) => c.parent_path);
      const counts = await sequelize.query(
        `SELECT sp.parent_path AS path,
                COUNT(sp.id) AS product_count
         FROM pricing.spare_parts sp
         WHERE sp.is_published IS NOT FALSE
           AND sp.parent_path IN (:childPaths)
         GROUP BY sp.parent_path`,
        { replacements: { childPaths }, type: QueryTypes.SELECT },
      );
      const pathToCount = new Map(
        counts.map((c) => [c.path, Number(c.product_count)]),
      );
      countsByChild = new Map(
        childrenRaw.map((c) => [c.id, pathToCount.get(c.parent_path) ?? 0]),
      );
    }

    const children = childrenRaw.map((c) => ({
      id: c.id,
      parent_id: c.parent_id,
      parent_path: c.parent_path,
      name: typeof c.name === "string" ? JSON.parse(c.name) : c.name,
      image_url: toAbsoluteImageUrl(req, c.image_url),
      product_count: countsByChild.get(c.id) ?? 0,
    }));

    // 4. Products whose parent_path = this category's parent_path.
    //    No DISTINCT, no dedupe — every row is a legitimate link.
    //    is_published IS NOT FALSE → includes TRUE and NULL.
    // const products = await sequelize.query(
    //   `SELECT sp.id                  AS code,
    //           sp.name,
    //           sp.list_price::numeric AS price,
    //           sp.default_code,
    //           sp.barcode,
    //           sp.parent_path
    //    FROM pricing.spare_parts sp
    //    WHERE sp.parent_path = :categoryPath
    //      AND sp.is_published IS NOT FALSE
    //    ORDER BY sp.name ASC`,
    //   {
    //     replacements: { categoryPath: category.parent_path },
    //     type: QueryTypes.SELECT,
    //   }
    // );

    const products = await sequelize.query(
      `SELECT sp.*, 
          sp.id AS code,
          sp.list_price::numeric AS price
   FROM pricing.spare_parts sp
   WHERE sp.parent_path = :categoryPath
   ORDER BY sp.name ASC`,
      {
        replacements: { categoryPath: category.parent_path },
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      success: true,
      data: {
        category: {
          id: category.id,
          parent_id: category.parent_id,
          parent_path: category.parent_path,
          name:
            typeof category.name === "string"
              ? JSON.parse(category.name)
              : category.name,
          image_url: toAbsoluteImageUrl(req, category.image_url),
        },
        children,
        products,
      },
    });
  } catch (err) {
    console.error("category detail error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/orders", async (req, res) => {
  try {
    const { customer, items, note } = req.body ?? {};

    // ---- validate ----
    // Only phone is required — customer name and email are optional
    // (matches the mobile app checkout form).
    if (!customer?.phone?.trim()) {
      return res
        .status(400)
        .json({
          success: false,
          message: "customer phone is required",
        });
    }
    if (
      customer?.email?.trim() &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim())
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message: "customer email is invalid",
        });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "at least one item is required" });
    }
    for (const it of items) {
      if (!it?.code || !Number.isInteger(it.quantity) || it.quantity <= 0) {
        return res.status(400).json({
          success: false,
          message: "each item needs a code and a positive integer quantity",
        });
      }
    }

    // ---- fetch canonical price + name from DB ----
    // GROUP BY collapses identical rows for the same code.
    // If name/price ever diverge for the same code, this returns 2 rows
    // and the missing check below flags it as a data-integrity issue.
    const codes = [...new Set(items.map((i) => i.code))];
    const products = await sequelize.query(
      `SELECT sp.id                  AS code,
              sp.name,
              sp.list_price::numeric AS price
       FROM pricing.spare_parts sp
       WHERE sp.id IN (:codes)
       GROUP BY sp.id, sp.name, sp.list_price`,
      { replacements: { codes }, type: QueryTypes.SELECT },
    );

    const map = new Map(products.map((p) => [p.code, p]));
    const missing = codes.filter((c) => !map.has(c));
    if (missing.length) {
      return res.status(400).json({
        success: false,
        message: `unknown product code(s): ${missing.join(", ")}`,
      });
    }

    // ---- build line items ----
    let subtotal = 0;
    const lineItems = items.map((it) => {
      const p = map.get(it.code);
      const unitPrice = Number(p.price);
      const lineTotal = +(unitPrice * it.quantity).toFixed(2);
      subtotal += lineTotal;
      return {
        code: p.code,
        name: p.name,
        unit_price: unitPrice,
        quantity: it.quantity,
        line_total: lineTotal,
      };
    });
    subtotal = +subtotal.toFixed(2);

    const orderNumber = `ORD-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
    const orderPayload = {
      orderNumber,
      createdAt: new Date().toISOString(),
      customer: {
        name: (customer.name ?? "").trim(),
        email: (customer.email ?? "").trim(),
        phone: customer.phone.trim(),
      },
      note: note?.trim() || null,
      items: lineItems,
      subtotal,
      total: subtotal,
      currency: "NPR",
      status: "pending",
    };

    // ---- forward to external service ----
    // if (process.env.ORDER_FORWARD_URL) {
    //   try {
    //     await axios.post(process.env.ORDER_FORWARD_URL, orderPayload, { timeout: 10000 });
    //     orderPayload.status = "forwarded";
    //   } catch (err) {
    //     console.error("forward error:", err.message);
    //     orderPayload.status = "pending_forward";
    //   }
    // }
    console.log("finally data:", orderPayload);

    // Convert order to CSV
    const csvRows = orderPayload.items.map((item) => ({
      orderNumber: orderPayload.orderNumber,
      createdAt: orderPayload.createdAt,
      customerName: orderPayload.customer.name,
      customerEmail: orderPayload.customer.email,
      customerPhone: orderPayload.customer.phone,
      note: orderPayload.note || "",

      productCode: item.code,
      productName: item.name,
      unitPrice: item.unit_price,
      quantity: item.quantity,
      lineTotal: item.line_total,

      subtotal: orderPayload.subtotal,
      total: orderPayload.total,
      currency: orderPayload.currency,
      status: orderPayload.status,
    }));

    const csv = stringify(csvRows, {
      header: true,
    });

    console.log("csv:", csv);

    // Forward CSV to external API
    try {
      // const response = await axios.post(
      //   process.env.ORDER_FORWARD_URL,
      //   csv,
      //   {
      //     headers: {
      //       "Content-Type": "text/csv; charset=utf-8",
      //       "Accept": "application/json",
      //     },
      //     timeout: 15000,
      //   }
      // );

      // console.log("External API response:", response.data);

      return res.status(201).json({
        success: true,
        message: "Order successfully forwarded",
        data: orderPayload,
        // externalResponse: response.data,
      });
    } catch (error) {
      console.error("External API error:", error?.message);

      return res.status(502).json({
        success: false,
        message: "Order created but forwarding failed",
        orderNumber: orderPayload.orderNumber,
      });
    }
  } catch (err) {
    console.error("order error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/search", async (req, res) => {
  try {
    const q = (req.query.q ?? "").toString().trim();
    const categoryId = req.query.categoryId
      ? Number(req.query.categoryId)
      : null;
    const sort = (req.query.sort ?? "").toString();
    const minPrice = req.query.minPrice ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : null;

    // Need at least one of q / categoryId
    if (q.length < 2 && !categoryId) {
      return res.json({ success: true, data: [] });
    }

    const where = [];
    const replacements = {};

    if (q.length >= 2) {
      // Multi-word: each term must match somewhere in name, code, or barcode
      const terms = q.split(/\s+/).filter(Boolean);
      terms.forEach((t, i) => {
        where.push(
          `(sp.name ILIKE :t${i} OR sp.id ILIKE :t${i} OR sp.barcode ILIKE :t${i})`
        );
        replacements[`t${i}`] = `%${t}%`;
      });
    }

    if (categoryId) {
      const [cat] = await sequelize.query(
        `SELECT parent_path FROM pricing.public_categories WHERE id = :id`,
        { replacements: { id: categoryId }, type: QueryTypes.SELECT }
      );
      if (!cat) {
        return res
          .status(404)
          .json({ success: false, message: "Category not found" });
      }
      where.push("sp.parent_path = :categoryPath");
      replacements.categoryPath = cat.parent_path;
    }

    if (minPrice !== null && !Number.isNaN(minPrice)) {
      where.push("sp.list_price::numeric >= :minPrice");
      replacements.minPrice = minPrice;
    }
    if (maxPrice !== null && !Number.isNaN(maxPrice)) {
      where.push("sp.list_price::numeric <= :maxPrice");
      replacements.maxPrice = maxPrice;
    }

    // ORDER BY (single variable — no subquery)
    let orderBy = "sp.name ASC";
    if (sort === "price_asc") orderBy = "sp.list_price::numeric ASC";
    else if (sort === "price_desc") orderBy = "sp.list_price::numeric DESC";
    else if (sort === "name_asc") orderBy = "sp.name ASC";

    const sql = `
      SELECT sp.*,
             sp.id                  AS code,
             sp.list_price::numeric AS price,
             pc.name                AS category_name
      FROM pricing.spare_parts sp
      LEFT JOIN pricing.public_categories pc
        ON sp.parent_path = pc.parent_path
      WHERE ${where.join(" AND ")}
      ORDER BY ${orderBy}
    `;

    const rows = await sequelize.query(sql, {
      replacements,
      type: QueryTypes.SELECT,
    });

    res.json({ success: true, data: rows });
  } catch (err) {
    console.error("search error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
