// src/tenant_db/connectionManager.js
import mongoose from 'mongoose';

const connectionPool = new Map();

export const getTenantConnection = async(subdomain) => {
    if (connectionPool.has(subdomain)) {
        const existingConn = connectionPool.get(subdomain);
        if (existingConn.readyState === 1) {
            return existingConn;
        }
    }

    const baseUri = process.env.MONGODB_BASE_URI || 'mongodb://127.0.0.1:27017';
    const tenantDbUri = `${baseUri}/sarh_tenant_${subdomain}?retryWrites=false`;

    const tenantConnection = mongoose.createConnection(tenantDbUri, {
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 5000,
    });

    tenantConnection.on('error', (err) => {
        console.error(`Database connection error for tenant [${subdomain}]:`, err);
    });

    connectionPool.set(subdomain, tenantConnection);
    return tenantConnection;
};