const express = require('express');
const { sequelize } = require('../db/database');
const { QueryTypes } = require('sequelize');

const router = express.Router();

router.get("/test", async (req, res) => {
  try {
    const data = await sequelize.query(
      'SELECT * FROM "pricing"."public_categories" LIMIT 70;',
      { type: QueryTypes.SELECT }
    );

    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("getdata error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
