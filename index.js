const express = require("express");
const dotenv = require("dotenv");
const cors = require("cors");
const path = require("path");
const { connectToDatabase } = require("./db/database");
dotenv.config();
const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());
// Per-subcategory sample images, one file per category in ./category-images
app.use("/category-images", express.static(path.join(__dirname, "category-images")));


app.use("/api", require("./routes/routes"));
// app.use('/uploads', express.static(path.join(__dirname, 'uploads',)));
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Server is healthy",
    status: "UP",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

const startServer = async (req,res) => {
  try {
    await connectToDatabase();
    app.listen(PORT,"0.0.0.0", () => {
      console.log(`Server is running on port http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Error starting the server:", error);
    process.exit(1);
  }
};

startServer();
