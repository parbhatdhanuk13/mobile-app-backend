const { Sequelize } = require('sequelize');
const dotenv = require('dotenv');
dotenv.config();

// const sequelize = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASSWORD, {
//   host: process.env.DB_HOST,
//   port: process.env.DB_PORT,
//   dialect: process.env.DB_DIALECT,
//   logging: false,
//     pool: {
//       max: 10,       // max concurrent connections (default: 5)
//       min: 2,        // min idle connections kept warm (default: 0)
//       acquire: 30000, // ms to wait for a connection before throwing (default: 60000)
//       idle: 10000,    // ms a connection can sit idle before being released (default: 10000)
//       evict: 1000,    // ms interval for evicting idle connections (default: 1000)
//     },
// });


//neon db in cloud

const sequelize = new Sequelize(process.env.DATABASE_URL,{
  logging: false,
    pool: {
      max: 10,       // max concurrent connections (default: 5)
      min: 2,        // min idle connections kept warm (default: 0)
      acquire: 30000, // ms to wait for a connection before throwing (default: 60000)
      idle: 10000,    // ms a connection can sit idle before being released (default: 10000)
      evict: 1000,    // ms interval for evicting idle connections (default: 1000)
    },
});


const connectToDatabase = async () => {
  try {
    await sequelize.authenticate();
    console.log('Database Connected Successfully.');
  } catch (error) {
    console.error('Unable to connect to the database:', error);
  }
};



module.exports = {connectToDatabase, sequelize};